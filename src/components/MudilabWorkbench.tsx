import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Bug,
  CheckCircle2,
  ClipboardCheck,
  Database,
  Download,
  FileCode2,
  FlaskConical,
  GitCompare,
  Layers,
  Play,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Square,
  Trash2,
  Upload,
  XCircle
} from 'lucide-react';
import type { CloudProviderInfo, Language, OllamaServerConfig } from '../types';
import type {
  MudilabBenchmarkTask,
  MudilabBranch,
  MudilabCertifyResponse,
  MudilabDifficulty,
  MudilabModelTarget,
  MudilabOverviewResponse,
  MudilabRunTrace,
  MudilabStrategyId,
  MudilabSuiteDetail
} from '../types/mudilab';
import {
  aggregateStrategyRuns,
  buildMudilabCsv,
  buildMudilabLatexTable,
  certifyExternalDataset,
  computePairedMcNemar,
  fetchMudilabOverview,
  fetchMudilabSuite,
  makeRunGroupKey,
  probeMudilabOracle,
  runMudilabStrategy,
  triggerFileDownload
} from '../services/mudilabClient';
import { OllamaService } from '../services/ollamaService';
import { OLLAMA_MODELS } from '../data/models';
import { MudilabParetoChart, SimpleMarkdownViewer } from './MudilabChartsAndDocs';
import { MudilabEvaluatorAuditPanel } from './MudilabEvaluatorAuditPanel';
import { LlamaServerControlCard, type LlamaServerStatusSnapshot } from './LlamaServerControlCard';
import { GeneralizationLabPanel } from './GeneralizationLabPanel';
import {
  ExecutionTerminal,
  type TerminalLogEntry,
  type TerminalProgressState
} from './ExecutionTerminal';
import { getQualityDisplayDescriptor, normalizeRawQualityStatus } from '../utils/energyCalculator';

interface MudilabWorkbenchProps {
  lang: Language;
  serverConfig: OllamaServerConfig;
  cloudProviders: CloudProviderInfo[];
  onOpenResultsViewer?: () => void;
  onRefreshConnection?: () => void;
}

type SubView =
  | 'ab_bench'
  | 'batch_pareto'
  | 'evaluator_audit'
  | 'datasets_certifier'
  | 'bug_register'
  | 'thesis_report'
  | 'generalization';

const BRANCH_LABELS: Record<MudilabBranch, { it: string; en: string }> = {
  cond_prob: { it: 'Prob. Condizionata', en: 'Conditional Prob.' },
  inter: { it: 'Intervento do()', en: 'Intervention do()' },
  coherence: { it: 'Coerenza Evidenze', en: 'Evidence Coherence' },
  counterfactual: { it: 'Controfattuale (Tian-Pearl)', en: 'Counterfactual (Tian-Pearl)' }
};

const DIFFICULTY_LABELS: Record<MudilabDifficulty, { it: string; en: string }> = {
  L1_easy: { it: 'L1 · Facile', en: 'L1 · Easy' },
  L2_medium: { it: 'L2 · Medio', en: 'L2 · Medium' },
  L3_hard: { it: 'L3 · Difficile', en: 'L3 · Hard' }
};

export const MudilabWorkbench: React.FC<MudilabWorkbenchProps> = ({
  lang,
  serverConfig,
  cloudProviders,
  onOpenResultsViewer,
  onRefreshConnection
}) => {
  const isIt = lang === 'it';

  // Core catalog state
  const [overview, setOverview] = useState<MudilabOverviewResponse | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  const [subView, setSubView] = useState<SubView>('ab_bench');
  const [selectedSuiteId, setSelectedSuiteId] = useState<string>('insurance_161');
  const [suiteDetail, setSuiteDetail] = useState<MudilabSuiteDetail | null>(null);
  const [loadingSuite, setLoadingSuite] = useState(false);
  const [networkVariant, setNetworkVariant] = useState<'base' | 'perturbed'>('base');

  const [customLocalTags, setCustomLocalTags] = useState<string[]>([]);
  const [newLocalTagInput, setNewLocalTagInput] = useState<string>('');
  const [customCloudModels, setCustomCloudModels] = useState<Array<{ provider: string; model: string }>>([]);
  const [newCloudProvider, setNewCloudProvider] = useState<string>('openrouter');
  const [newCloudModelInput, setNewCloudModelInput] = useState<string>('');
  const [localListFilter, setLocalListFilter] = useState<string>('');
  const [cloudListFilter, setCloudListFilter] = useState<string>('');
  const [llamaServerStatus, setLlamaServerStatus] = useState<LlamaServerStatusSnapshot | null>(null);

  const PRIORITY_CLOUD_ORDER = ['openrouter', 'groq', 'nvidia', 'gemini'];
  const configuredCloud = useMemo(() => {
    const rank = (id: string) => {
      const idx = PRIORITY_CLOUD_ORDER.indexOf(id);
      return idx === -1 ? 99 : idx;
    };
    return cloudProviders
      .filter((p) => p.configured && p.models && p.models.length > 0 && p.capability !== 'video_impacts')
      .sort((a, b) => rank(a.id) - rank(b.id));
  }, [cloudProviders]);

  const unconfiguredPriorityCloud = useMemo(
    () =>
      cloudProviders.filter(
        (p) => !p.configured && PRIORITY_CLOUD_ORDER.includes(p.id) && p.models && p.models.length > 0
      ),
    [cloudProviders]
  );

  // Build unified catalog of selectable model targets:
  // 1) Local Ollama SLMs (live installed + custom tags + standard OLLAMA_MODELS catalog)
  // 2) Configured Cloud Models
  // 3) Offline Dry-Run presets
  const localOllamaTargets = useMemo<MudilabModelTarget[]>(() => {
    const installedSet = new Set(serverConfig.availableModels || []);
    const orderedTags: string[] = [];
    const seen = new Set<string>();

    const pushTag = (tag: string) => {
      const clean = tag.trim();
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      orderedTags.push(clean);
    };

    // Live installed models first
    for (const m of serverConfig.availableModels || []) pushTag(m);
    // User-added custom local tags
    for (const m of customLocalTags) pushTag(m);
    // Standard SLM presets from CasualWatt catalog (always selectable even before Ollama connects)
    for (const m of OLLAMA_MODELS) {
      if (m.parameterSizeB <= 16) pushTag(m.tag);
    }

    const targets: MudilabModelTarget[] = orderedTags.map((tag) => {
      const isInstalled = serverConfig.isConnected && installedSet.has(tag);
      return {
        key: `local_ollama::local::${tag}`,
        label: isInstalled
          ? `${tag} · Ollama Live`
          : `${tag} · Ollama Locale${serverConfig.isConnected ? ' (non installato)' : ''}`,
        tier: 'local_slm',
        executionTarget: 'local_ollama',
        model: tag,
        cloudProvider: null
      };
    });

    if (llamaServerStatus?.running) {
      const llamaModel = (llamaServerStatus.activeModel || llamaServerStatus.model || 'qwen3.5:4b').trim();
      targets.unshift({
        key: `local_llamacpp::local::${llamaModel}`,
        label: `${llamaModel} · llama-server (GBNF / llguidance)`,
        tier: 'local_slm',
        executionTarget: 'local_llamacpp',
        model: llamaModel,
        cloudProvider: null
      });
    }

    return targets;
  }, [serverConfig.isConnected, serverConfig.availableModels, customLocalTags, llamaServerStatus]);

  const cloudModelTargets = useMemo<MudilabModelTarget[]>(() => {
    const out: MudilabModelTarget[] = [];
    const seen = new Set<string>();
    const addCloud = (providerId: string, modelId: string, isReady: boolean) => {
      const key = `cloud_model::${providerId}::${modelId}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({
        key,
        label: isReady
          ? `${modelId} · Cloud (${providerId})`
          : `${modelId} · Cloud (${providerId} · chiave mancante)`,
        tier: 'cloud',
        executionTarget: 'cloud_model',
        model: modelId,
        cloudProvider: providerId
      });
    };

    for (const cm of customCloudModels) {
      const provObj = cloudProviders.find((p) => p.id === cm.provider);
      addCloud(cm.provider, cm.model, Boolean(provObj?.configured));
    }
    for (const p of configuredCloud) {
      for (const m of p.models) addCloud(p.id, m, true);
    }
    for (const p of unconfiguredPriorityCloud) {
      for (const m of p.models) addCloud(p.id, m, false);
    }
    return out;
  }, [configuredCloud, unconfiguredPriorityCloud, customCloudModels, cloudProviders]);

  const dryRunTargets = useMemo<MudilabModelTarget[]>(
    () => [
      {
        key: 'simulator::local::llama3.2:3b',
        label: 'llama3.2:3b · SLM Dry-Run (offline)',
        tier: 'local_slm',
        executionTarget: 'simulator',
        model: 'llama3.2:3b',
        cloudProvider: null
      },
      {
        key: 'simulator::local::qwen2.5:7b',
        label: 'qwen2.5:7b · SLM Dry-Run (offline)',
        tier: 'local_slm',
        executionTarget: 'simulator',
        model: 'qwen2.5:7b',
        cloudProvider: null
      },
      {
        key: 'simulator::cloud::gemini-2.5-flash',
        label: 'gemini-2.5-flash · Cloud Dry-Run (offline)',
        tier: 'cloud',
        executionTarget: 'simulator',
        model: 'gemini-2.5-flash',
        cloudProvider: 'gemini'
      }
    ],
    []
  );

  const localDryRunTargets = useMemo(
    () => dryRunTargets.filter((t) => t.tier === 'local_slm'),
    [dryRunTargets]
  );
  const cloudDryRunTargets = useMemo(
    () => dryRunTargets.filter((t) => t.tier === 'cloud'),
    [dryRunTargets]
  );

  const availableModelTargets = useMemo<MudilabModelTarget[]>(
    () => [...localOllamaTargets, ...cloudModelTargets, ...dryRunTargets],
    [localOllamaTargets, cloudModelTargets, dryRunTargets]
  );

  const handleAddCustomLocalTag = () => {
    const tag = newLocalTagInput.trim();
    if (!tag) return;
    setCustomLocalTags((prev) => (prev.includes(tag) ? prev : [tag, ...prev]));
    const newKey = `local_ollama::local::${tag}`;
    setModelAKey(newKey);
    setSelectedBatchModelKeys((prev) => (prev.includes(newKey) ? prev : [newKey, ...prev]));
    setNewLocalTagInput('');
  };

  const handleAddCustomCloudModel = () => {
    const modelId = newCloudModelInput.trim();
    if (!modelId) return;
    setCustomCloudModels((prev) =>
      prev.some((c) => c.provider === newCloudProvider && c.model === modelId)
        ? prev
        : [{ provider: newCloudProvider, model: modelId }, ...prev]
    );
    const newKey = `cloud_model::${newCloudProvider}::${modelId}`;
    setModelBKey(newKey);
    setSelectedBatchModelKeys((prev) => (prev.includes(newKey) ? prev : [newKey, ...prev]));
    setNewCloudModelInput('');
  };

  // Model A & optional Model B for Live A/B Bench
  const [modelAKey, setModelAKey] = useState<string>('');
  const [useDifferentModelB, setUseDifferentModelB] = useState<boolean>(false);
  const [modelBKey, setModelBKey] = useState<string>('');

  // Multi-Model selection for Batch Campaign
  const [selectedBatchModelKeys, setSelectedBatchModelKeys] = useState<string[]>([]);

  useEffect(() => {
    if (availableModelTargets.length === 0) return;
    if (!availableModelTargets.some((t) => t.key === modelAKey)) {
      // Default to first installed local Ollama SLM, else llama3.2:3b local SLM
      const preferredLocal =
        localOllamaTargets.find((t) => serverConfig.availableModels.includes(t.model)) ||
        localOllamaTargets.find((t) => t.model === 'llama3.2:3b') ||
        localOllamaTargets[0];
      setModelAKey(preferredLocal ? preferredLocal.key : availableModelTargets[0].key);
    }
    if (!availableModelTargets.some((t) => t.key === modelBKey)) {
      const preferredB = cloudModelTargets[0] || localOllamaTargets[1] || availableModelTargets[0];
      setModelBKey(preferredB.key);
    }
    if (selectedBatchModelKeys.length === 0) {
      const installedLocal = localOllamaTargets.filter((t) => serverConfig.availableModels.includes(t.model));
      if (installedLocal.length > 0) {
        const picked = [installedLocal[0].key];
        if (installedLocal[1]) picked.push(installedLocal[1].key);
        else if (cloudModelTargets[0]) picked.push(cloudModelTargets[0].key);
        setSelectedBatchModelKeys(picked);
      } else {
        const defaults = [
          (localOllamaTargets.find((t) => t.model === 'llama3.2:3b') || localOllamaTargets[0])?.key,
          cloudModelTargets[0]?.key || 'simulator::cloud::gemini-2.5-flash'
        ].filter(Boolean) as string[];
        setSelectedBatchModelKeys(defaults);
      }
    }
  }, [
    availableModelTargets,
    localOllamaTargets,
    cloudModelTargets,
    serverConfig.availableModels,
    modelAKey,
    modelBKey,
    selectedBatchModelKeys.length
  ]);

  const modelATarget = useMemo(
    () => availableModelTargets.find((t) => t.key === modelAKey) || availableModelTargets[0],
    [availableModelTargets, modelAKey]
  );
  const modelBTarget = useMemo(
    () =>
      useDifferentModelB
        ? availableModelTargets.find((t) => t.key === modelBKey) || modelATarget
        : modelATarget,
    [useDifferentModelB, availableModelTargets, modelBKey, modelATarget]
  );

  // View 1: Live A/B Bench state (default C0 No-NCAS vs B1 With-NCAS!)
  const [branchFilter, setBranchFilter] = useState<'all' | MudilabBranch>('all');
  const [difficultyFilter, setDifficultyFilter] = useState<'all' | MudilabDifficulty>('all');
  const [selectedTaskId, setSelectedTaskId] = useState<string>('');
  const [customQuery, setCustomQuery] = useState<string>('');
  const [useCustomOnly, setUseCustomOnly] = useState<boolean>(false);
  const [strategyA, setStrategyA] = useState<MudilabStrategyId>('C0_direct_llm');
  const [strategyB, setStrategyB] = useState<MudilabStrategyId>('B1_py_number_only');
  const [runningAB, setRunningAB] = useState(false);
  const [abError, setAbError] = useState<string | null>(null);
  const [traceA, setTraceA] = useState<MudilabRunTrace | null>(null);
  const [traceB, setTraceB] = useState<MudilabRunTrace | null>(null);
  const [abLogs, setAbLogs] = useState<TerminalLogEntry[]>([]);
  const [abProgress, setAbProgress] = useState<TerminalProgressState | null>(null);

  // View 2: Multi-Model Batch & Pareto state
  const [batchStrategies, setBatchStrategies] = useState<MudilabStrategyId[]>([
    'C0_direct_llm',
    'A2_llm_tools_typed',
    'B1_py_number_only',
    'B3_py_single_pass'
  ]);
  const [batchSubset, setBatchSubset] = useState<string>('8');
  const [noThinkOllama, setNoThinkOllama] = useState<boolean>(true);
  const [batchRuns, setBatchRuns] = useState<MudilabRunTrace[]>(() => {
    try {
      const raw = localStorage.getItem('casualwatt_mudilab_last_campaign');
      if (!raw) return [];
      const parsed = JSON.parse(raw) as { runs?: MudilabRunTrace[] };
      return Array.isArray(parsed?.runs) ? parsed.runs : [];
    } catch {
      return [];
    }
  });
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{
    done: number;
    total: number;
    currentLabel: string;
    lastMs?: number;
    passed: number;
    failed: number;
  }>({
    done: 0,
    total: 0,
    currentLabel: '',
    passed: 0,
    failed: 0
  });
  const [batchLogs, setBatchLogs] = useState<TerminalLogEntry[]>([]);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const batchAbortRef = useRef<AbortController | null>(null);

  const pushTerminalLog = (
    setter: React.Dispatch<React.SetStateAction<TerminalLogEntry[]>>,
    level: TerminalLogEntry['level'],
    message: string,
    detail?: string
  ) => {
    const timestamp = new Date().toTimeString().slice(0, 8);
    setter((prev) => [
      ...prev.slice(-299),
      { id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, timestamp, level, message, detail }
    ]);
  };
  const [mcNemarKeyX, setMcNemarKeyX] = useState<string>('');
  const [mcNemarKeyY, setMcNemarKeyY] = useState<string>('');
  const [runAuditFilter, setRunAuditFilter] = useState<'all' | 'wrong' | 'correct'>('all');
  const [inspectedRunId, setInspectedRunId] = useState<string | null>(null);

  // View 4: Datasets, Oracle Probe & External Certifier state
  const [probeLabel, setProbeLabel] = useState<string>('backward_reasoning');
  const [probeTargetVar, setProbeTargetVar] = useState<string>('');
  const [probeTargetState, setProbeTargetState] = useState<string>('');
  const [probePairs, setProbePairs] = useState<Array<{ variable: string; state: string }>>([]);
  const [probeResult, setProbeResult] = useState<Record<string, unknown> | null>(null);
  const [probeLoading, setProbeLoading] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);

  const [extSuiteName, setExtSuiteName] = useState<string>('');
  const [extBifText, setExtBifText] = useState<string>('');
  const [extCsvText, setExtCsvText] = useState<string>('');
  const [extCertifying, setExtCertifying] = useState(false);
  const [extResult, setExtResult] = useState<MudilabCertifyResponse | null>(null);
  const [extError, setExtError] = useState<string | null>(null);

  // View 5: Bug register state
  const [bugSearch, setBugSearch] = useState('');
  const [bugSeverity, setBugSeverity] = useState<'all' | 'bloccante' | 'critica' | 'alta'>('all');
  const [showFullBugMd, setShowFullBugMd] = useState(false);

  // View 6: Thesis report state
  const [showFullReportMd, setShowFullReportMd] = useState(true);

  const loadOverview = async () => {
    setLoadingOverview(true);
    setOverviewError(null);
    try {
      const data = await fetchMudilabOverview();
      setOverview(data);
      if (data.suites.length > 0 && !data.suites.some((s) => s.suiteId === selectedSuiteId)) {
        setSelectedSuiteId(data.suites[0].suiteId);
      }
    } catch (err) {
      setOverviewError(err instanceof Error ? err.message : 'Failed to load NCAS overview');
    } finally {
      setLoadingOverview(false);
    }
  };

  useEffect(() => {
    void loadOverview();
  }, []);

  useEffect(() => {
    let active = true;
    setLoadingSuite(true);
    fetchMudilabSuite(selectedSuiteId)
      .then((detail) => {
        if (!active) return;
        setSuiteDetail(detail);
        if (detail.tasks.length > 0) {
          setSelectedTaskId(detail.tasks[0].taskId);
          setCustomQuery(detail.tasks[0].query);
          setUseCustomOnly(false);
        }
        const net = networkVariant === 'base' ? detail.baseNetwork : detail.perturbedNetwork;
        if (net.nodes.length >= 2) {
          const tNode = net.nodes[net.nodes.length - 1];
          const eNode = net.nodes[0];
          setProbeTargetVar(tNode.name);
          setProbeTargetState(tNode.states[0] || '');
          setProbePairs([{ variable: eNode.name, state: eNode.states[0] || '' }]);
        }
      })
      .catch((err) => {
        if (active) setOverviewError(err instanceof Error ? err.message : 'Failed to load suite');
      })
      .finally(() => {
        if (active) setLoadingSuite(false);
      });
    return () => {
      active = false;
    };
  }, [selectedSuiteId]);

  const activeNetwork = useMemo(() => {
    if (!suiteDetail) return null;
    return networkVariant === 'base' ? suiteDetail.baseNetwork : suiteDetail.perturbedNetwork;
  }, [suiteDetail, networkVariant]);

  const filteredTasks = useMemo(() => {
    if (!suiteDetail) return [];
    return suiteDetail.tasks.filter((t) => {
      if (branchFilter !== 'all' && t.ramo !== branchFilter) return false;
      if (difficultyFilter !== 'all' && t.difficulty !== difficultyFilter) return false;
      return true;
    });
  }, [suiteDetail, branchFilter, difficultyFilter]);

  const selectedTask: MudilabBenchmarkTask | null = useMemo(() => {
    if (useCustomOnly || !suiteDetail) return null;
    return filteredTasks.find((t) => t.taskId === selectedTaskId) || filteredTasks[0] || null;
  }, [suiteDetail, selectedTaskId, filteredTasks, useCustomOnly]);

  const handleSelectTask = (taskId: string) => {
    setSelectedTaskId(taskId);
    setUseCustomOnly(false);
    const found = suiteDetail?.tasks.find((t) => t.taskId === taskId);
    if (found) {
      setCustomQuery(found.query);
      if (found.networkVariant === 'base' || found.networkVariant === 'perturbed') {
        setNetworkVariant(found.networkVariant);
      }
    }
  };

  const handleRunAB = async (mode: 'singleA' | 'compareAB') => {
    const q = customQuery.trim();
    if (!q || !modelATarget) return;
    const totalSteps = mode === 'compareAB' && modelBTarget ? 2 : 1;
    let passed = 0;
    let failed = 0;
    setRunningAB(true);
    setAbError(null);
    setAbLogs([]);
    setAbProgress({
      done: 0,
      total: totalSteps,
      label: `Config A · ${modelATarget.model} (${strategyA})`,
      passed: 0,
      failed: 0
    });
    pushTerminalLog(
      setAbLogs,
      'info',
      `START A/B · suite=${selectedSuiteId} (${networkVariant})`,
      `A: ${modelATarget.model}/${strategyA}${totalSteps === 2 && modelBTarget ? ` | B: ${modelBTarget.model}/${strategyB}` : ''}`
    );
    try {
      const taskMeta = selectedTask && selectedTask.query === q ? selectedTask : null;
      pushTerminalLog(setAbLogs, 'phase', `[1/${totalSteps}] Esecuzione Config A → ${modelATarget.model} · ${strategyA}`);
      const resA = await runMudilabStrategy({
        strategyId: strategyA,
        suiteId: selectedSuiteId,
        networkVariant,
        query: q,
        executionTarget: modelATarget.executionTarget,
        model: modelATarget.model,
        cloudProvider: modelATarget.cloudProvider,
        ollamaHost: serverConfig.host,
        llamacppHost: llamaServerStatus?.targetUrl || 'http://127.0.0.1:8081',
        noThink: noThinkOllama,
        sensorBridgeHost: serverConfig.sensorBridgeHost,
        sensorBridgeConnected: serverConfig.sensorBridgeConnected,
        taskMeta
      });
      setTraceA(resA);
      const okA = resA.verdict?.overallCorrect === true;
      if (resA.verdict) {
        if (okA) passed++;
        else failed++;
      }
      const energyA = resA.energy?.grossJ != null ? `${resA.energy.grossJ.toFixed(2)} J` : '— J';
      pushTerminalLog(
        setAbLogs,
        resA.verdict ? (okA ? 'success' : 'warn') : 'info',
        `[1/${totalSteps}] Config A ${resA.verdict ? (okA ? 'PASS' : 'FAIL') : 'DONE'} · ${(resA.totalLatencyMs / 1000).toFixed(2)}s · ${energyA}`,
        `answer=${String(resA.finalAnswer || '').slice(0, 90)}${resA.verdict?.failureCategory && resA.verdict.failureCategory !== 'none' ? ` | err=${resA.verdict.failureCategory}` : ''}`
      );
      setAbProgress({
        done: 1,
        total: totalSteps,
        label: totalSteps === 2 && modelBTarget ? `Config B · ${modelBTarget.model} (${strategyB})` : 'Completato',
        passed,
        failed
      });

      if (mode === 'compareAB' && modelBTarget) {
        pushTerminalLog(setAbLogs, 'phase', `[2/${totalSteps}] Esecuzione Config B → ${modelBTarget.model} · ${strategyB}`);
        const resB = await runMudilabStrategy({
          strategyId: strategyB,
          suiteId: selectedSuiteId,
          networkVariant,
          query: q,
          executionTarget: modelBTarget.executionTarget,
          model: modelBTarget.model,
          cloudProvider: modelBTarget.cloudProvider,
          ollamaHost: serverConfig.host,
          llamacppHost: llamaServerStatus?.targetUrl || 'http://127.0.0.1:8081',
          noThink: noThinkOllama,
          sensorBridgeHost: serverConfig.sensorBridgeHost,
          sensorBridgeConnected: serverConfig.sensorBridgeConnected,
          taskMeta
        });
        setTraceB(resB);
        const okB = resB.verdict?.overallCorrect === true;
        if (resB.verdict) {
          if (okB) passed++;
          else failed++;
        }
        const energyB = resB.energy?.grossJ != null ? `${resB.energy.grossJ.toFixed(2)} J` : '— J';
        pushTerminalLog(
          setAbLogs,
          resB.verdict ? (okB ? 'success' : 'warn') : 'info',
          `[2/${totalSteps}] Config B ${resB.verdict ? (okB ? 'PASS' : 'FAIL') : 'DONE'} · ${(resB.totalLatencyMs / 1000).toFixed(2)}s · ${energyB}`,
          `answer=${String(resB.finalAnswer || '').slice(0, 90)}${resB.verdict?.failureCategory && resB.verdict.failureCategory !== 'none' ? ` | err=${resB.verdict.failureCategory}` : ''}`
        );
        setAbProgress({
          done: 2,
          total: totalSteps,
          label: isIt ? 'Confronto A vs B completato' : 'A vs B comparison completed',
          passed,
          failed
        });
      } else {
        setTraceB(null);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Run failed';
      setAbError(msg);
      pushTerminalLog(setAbLogs, 'error', `Errore esecuzione A/B: ${msg}`);
    } finally {
      setRunningAB(false);
    }
  };

  // Multi-Model Batch Campaign helpers
  const selectBatchTasks = (): MudilabBenchmarkTask[] => {
    if (!suiteDetail) return [];
    const tasks = suiteDetail.tasks;
    if (batchSubset === 'dev') return tasks.filter((t) => t.split === 'dev');
    if (batchSubset === 'held-out') return tasks.filter((t) => t.split === 'held-out');
    if (batchSubset === 'L1_easy' || batchSubset === 'L2_medium' || batchSubset === 'L3_hard') {
      return tasks.filter((t) => t.difficulty === batchSubset);
    }
    if (batchSubset === 'tiered_12' || batchSubset === 'tiered_24') {
      const perTier = batchSubset === 'tiered_12' ? 4 : 8;
      const tiers: MudilabDifficulty[] = ['L1_easy', 'L2_medium', 'L3_hard'];
      const branches: MudilabBranch[] = ['cond_prob', 'inter', 'coherence', 'counterfactual'];
      const picked: MudilabBenchmarkTask[] = [];
      for (const tier of tiers) {
        const tierPool = tasks.filter((t) => t.difficulty === tier);
        const buckets = branches.map((b) => tierPool.filter((t) => t.ramo === b));
        const tierPicked: MudilabBenchmarkTask[] = [];
        let idx = 0;
        while (tierPicked.length < perTier && tierPicked.length < tierPool.length) {
          let added = false;
          for (const bucket of buckets) {
            if (idx < bucket.length && tierPicked.length < perTier) {
              tierPicked.push(bucket[idx]);
              added = true;
            }
          }
          if (!added) break;
          idx++;
        }
        picked.push(...tierPicked);
      }
      return picked;
    }
    if (batchSubset === 'all') return tasks;
    const count = Number(batchSubset) || 8;
    const branches: MudilabBranch[] = ['cond_prob', 'inter', 'coherence', 'counterfactual'];
    const buckets = branches.map((b) => tasks.filter((t) => t.ramo === b));
    const picked: MudilabBenchmarkTask[] = [];
    let idx = 0;
    while (picked.length < count && picked.length < tasks.length) {
      let addedAny = false;
      for (const bucket of buckets) {
        if (idx < bucket.length && picked.length < count) {
          picked.push(bucket[idx]);
          addedAny = true;
        }
      }
      if (!addedAny) break;
      idx++;
    }
    return picked;
  };

  const handleRunBatch = async () => {
    const modelsToRun = availableModelTargets.filter((t) => selectedBatchModelKeys.includes(t.key));
    if (batchStrategies.length === 0 || modelsToRun.length === 0) return;
    const tasks = selectBatchTasks();
    if (tasks.length === 0) return;

    const controller = new AbortController();
    batchAbortRef.current = controller;
    setBatchRunning(true);
    setBatchError(null);
    setSaveMessage(null);
    setBatchRuns([]);
    setBatchLogs([]);
    setInspectedRunId(null);

    const total = tasks.length * batchStrategies.length * modelsToRun.length;
    setBatchProgress({ done: 0, total, currentLabel: '', passed: 0, failed: 0 });
    pushTerminalLog(
      setBatchLogs,
      'info',
      `START Campagna NCAS · suite=${selectedSuiteId} · ${total} run (${tasks.length} task × ${batchStrategies.length} strategie × ${modelsToRun.length} modelli)`,
      `Strategie: ${batchStrategies.join(', ')} | Bridge: ${serverConfig.sensorBridgeConnected ? 'ON' : 'OFF'}`
    );

    const collected: MudilabRunTrace[] = [];
    let done = 0;
    let passed = 0;
    let failed = 0;

    try {
      await fetchMudilabSuite(selectedSuiteId).catch(() => undefined);
      for (const mt of modelsToRun) {
        for (const strat of batchStrategies) {
          for (const task of tasks) {
            if (controller.signal.aborted) break;
            const runIdx = done + 1;
            setBatchProgress((prev) => ({
              done,
              total,
              currentLabel: `${mt.model} · ${strat} · ${task.taskId} (${task.ramo})`,
              lastMs: prev.lastMs,
              passed,
              failed
            }));
            pushTerminalLog(
              setBatchLogs,
              'phase',
              `[${String(runIdx).padStart(2, '0')}/${String(total).padStart(2, '0')}] RUN ${mt.model} · ${strat} · ${task.taskId} (${task.ramo})`
            );
            const variantToUse =
              task.networkVariant === 'base' || task.networkVariant === 'perturbed'
                ? task.networkVariant
                : networkVariant;

            let trace: MudilabRunTrace;
            try {
              trace = await runMudilabStrategy(
                {
                  strategyId: strat,
                  suiteId: selectedSuiteId,
                  networkVariant: variantToUse,
                  query: task.query,
                  executionTarget: mt.executionTarget,
                  model: mt.model,
                  cloudProvider: mt.cloudProvider,
                  ollamaHost: serverConfig.host,
                  llamacppHost: llamaServerStatus?.targetUrl || 'http://127.0.0.1:8081',
                  noThink: noThinkOllama,
                  sensorBridgeHost: serverConfig.sensorBridgeHost,
                  sensorBridgeConnected: serverConfig.sensorBridgeConnected,
                  taskMeta: task
                },
                controller.signal
              );
            } catch (taskErr) {
              if (controller.signal.aborted || (taskErr as Error).name === 'AbortError') {
                throw taskErr;
              }
              const errMsg = taskErr instanceof Error ? taskErr.message : String(taskErr);
              const track: 'C0' | 'A' | 'B' =
                strat === 'C0_direct_llm' ? 'C0' : strat.startsWith('A') ? 'A' : 'B';
              trace = {
                runId: `mudi_err_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                timestampUtc: new Date().toISOString(),
                executionStatus: 'FAILED_BEFORE_INFERENCE',
                scoringStatus: 'NOT_SCORED',
                errorReason: errMsg,
                strategyId: strat,
                track,
                toolCaller: track === 'C0' ? 'none' : track === 'A' ? 'llm' : 'python',
                suiteId: selectedSuiteId,
                networkVariant: variantToUse,
                networkName: activeNetwork?.name || 'unknown',
                networkSha256: activeNetwork?.sha256 || '',
                executionTarget: mt.executionTarget,
                isSimulated: mt.executionTarget === 'simulator',
                model: mt.model,
                cloudProvider: mt.cloudProvider || null,
                query: task.query,
                taskId: task.taskId,
                ramo: task.ramo,
                predictedLabel: '',
                predictedInput: {},
                predictedTarget: {},
                adjustments: [],
                toolCalls: [],
                toolResult: { ok: false, error: errMsg },
                finalAnswer: `Runtime error: ${errMsg}`,
                steps: [],
                totalLatencyMs: 0,
                totalPromptTokens: 0,
                totalCompletionTokens: 0,
                energy: {
                  grossJ: null,
                  incrementalJ: null,
                  domain: 'unavailable',
                  qualityBadge: 'UNAVAILABLE',
                  rawStatus: 'UNAVAILABLE',
                  method: 'unavailable'
                },
                toolInvocationMode: 'none',
                verdict: null
              };
            }
            collected.push(trace);
            done++;
            const isOpFail = trace.executionStatus === 'FAILED_BEFORE_INFERENCE';
            const isOk = trace.verdict?.overallCorrect === true;
            if (isOpFail || !isOk) failed++;
            else passed++;

            const eStr =
              trace.energy?.grossJ != null
                ? `${trace.energy.grossJ.toFixed(2)} J${trace.energy.incrementalJ != null ? ` (inc ${trace.energy.incrementalJ.toFixed(2)} J)` : ''}`
                : '— J';
            const latStr = trace.totalLatencyMs > 0 ? `${(trace.totalLatencyMs / 1000).toFixed(2)}s` : '—';
            pushTerminalLog(
              setBatchLogs,
              isOpFail ? 'error' : isOk ? 'success' : 'warn',
              `[${String(done).padStart(2, '0')}/${String(total).padStart(2, '0')}] ${isOpFail ? 'ERROR' : isOk ? 'PASS' : 'FAIL'} ${mt.model} · ${strat} · ${task.taskId} · ${latStr} · ${eStr}`,
              isOpFail
                ? String(trace.errorReason || 'Operational error')
                : [
                    trace.verdict?.failureCategory && trace.verdict.failureCategory !== 'none'
                      ? `cat=${trace.verdict.failureCategory}`
                      : null,
                    trace.verdict?.expectedSummary ? `exp=${trace.verdict.expectedSummary}` : null,
                    `tok=${trace.totalPromptTokens}/${trace.totalCompletionTokens}`
                  ]
                    .filter(Boolean)
                    .join(' | ')
            );

            const snapshot = [...collected];
            setBatchRuns(snapshot);
            try {
              localStorage.setItem(
                'casualwatt_mudilab_last_campaign',
                JSON.stringify({ suiteId: selectedSuiteId, savedAtUtc: new Date().toISOString(), runs: snapshot })
              );
            } catch {
              // ignore storage quota
            }
            setBatchProgress({
              done,
              total,
              currentLabel: `${mt.model} · ${strat} · ${task.taskId}`,
              lastMs: trace.totalLatencyMs,
              passed,
              failed
            });
          }
          if (controller.signal.aborted) break;
        }
        if (controller.signal.aborted) break;
      }
      if (controller.signal.aborted) {
        pushTerminalLog(setBatchLogs, 'warn', `Campagna interrotta dall'utente (${done}/${total} completati · PASS ${passed} / FAIL ${failed})`);
      } else {
        pushTerminalLog(
          setBatchLogs,
          'success',
          `COMPLETE Campagna NCAS terminata: ${done}/${total} · PASS ${passed} (${total > 0 ? ((passed / total) * 100).toFixed(1) : '0.0'}%) · FAIL ${failed}`
        );
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        const msg = err instanceof Error ? err.message : 'Batch execution error';
        setBatchError(msg);
        pushTerminalLog(setBatchLogs, 'error', `Errore batch: ${msg}`);
      } else {
        pushTerminalLog(setBatchLogs, 'warn', `Campagna interrotta (${done}/${total} salvati)`);
      }
    } finally {
      setBatchRunning(false);
      batchAbortRef.current = null;
      if (collected.length > 0) {
        void persistMudilabCampaign(collected, true);
      }
    }
  };

  const handleAbortBatch = () => {
    batchAbortRef.current?.abort();
  };

  const batchAggregates = useMemo(() => aggregateStrategyRuns(batchRuns), [batchRuns]);

  useEffect(() => {
    if (batchAggregates.length === 0) return;
    if (!batchAggregates.some((a) => a.groupKey === mcNemarKeyX)) {
      setMcNemarKeyX(batchAggregates[0].groupKey);
    }
    if (!batchAggregates.some((a) => a.groupKey === mcNemarKeyY)) {
      setMcNemarKeyY(batchAggregates[Math.min(1, batchAggregates.length - 1)].groupKey);
    }
  }, [batchAggregates, mcNemarKeyX, mcNemarKeyY]);

  const mcNemarResult = useMemo(() => {
    const runsX = batchRuns.filter((r) => makeRunGroupKey(r) === mcNemarKeyX);
    const runsY = batchRuns.filter((r) => makeRunGroupKey(r) === mcNemarKeyY);
    return computePairedMcNemar(runsX, runsY);
  }, [batchRuns, mcNemarKeyX, mcNemarKeyY]);

  // High-level thesis takeaways from current campaign (NCAS vs C0 & SLM+NCAS vs Cloud)
  const campaignImpactSummary = useMemo(() => {
    if (batchAggregates.length === 0) return null;
    const withMudilab = batchAggregates.filter((a) => a.strategyId !== 'C0_direct_llm');
    const c0Rows = batchAggregates.filter((a) => a.strategyId === 'C0_direct_llm');
    const bestMudilab = withMudilab.reduce(
      (best, cur) => (!best || cur.accuracy > best.accuracy ? cur : best),
      null as (typeof batchAggregates)[number] | null
    );
    const bestC0 = c0Rows.reduce(
      (best, cur) => (!best || cur.accuracy > best.accuracy ? cur : best),
      null as (typeof batchAggregates)[number] | null
    );
    const bestSlmMudilab = withMudilab
      .filter((a) => a.tier === 'local_slm')
      .reduce(
        (best, cur) => (!best || cur.accuracy > best.accuracy ? cur : best),
        null as (typeof batchAggregates)[number] | null
      );
    const bestCloudDirect = c0Rows
      .filter((a) => a.tier === 'cloud')
      .reduce(
        (best, cur) => (!best || cur.accuracy > best.accuracy ? cur : best),
        null as (typeof batchAggregates)[number] | null
      );
    return { bestMudilab, bestC0, bestSlmMudilab, bestCloudDirect };
  }, [batchAggregates]);

  const batchDifficultyRows = useMemo(() => {
    const taskDiffLookup = new Map<string, MudilabDifficulty>();
    for (const t of suiteDetail?.tasks || []) {
      if (t.difficulty) taskDiffLookup.set(t.taskId, t.difficulty);
    }
    const tiers: MudilabDifficulty[] = ['L1_easy', 'L2_medium', 'L3_hard'];
    const grouped = new Map<
      string,
      {
        groupKey: string;
        model: string;
        strategyId: MudilabStrategyId;
        byTier: Record<MudilabDifficulty, { n: number; correct: number }>;
      }
    >();
    let hasAnyDiff = false;
    for (const r of batchRuns) {
      const tier = r.difficulty || (r.taskId ? taskDiffLookup.get(r.taskId) : undefined);
      if (!tier) continue;
      hasAnyDiff = true;
      const gk = makeRunGroupKey(r);
      let row = grouped.get(gk);
      if (!row) {
        row = {
          groupKey: gk,
          model: r.model,
          strategyId: r.strategyId,
          byTier: {
            L1_easy: { n: 0, correct: 0 },
            L2_medium: { n: 0, correct: 0 },
            L3_hard: { n: 0, correct: 0 }
          }
        };
        grouped.set(gk, row);
      }
      if (r.verdict) {
        row.byTier[tier].n += 1;
        if (r.verdict.overallCorrect) row.byTier[tier].correct += 1;
      }
    }
    if (!hasAnyDiff) return { tiers, rows: [] };
    return { tiers, rows: Array.from(grouped.values()) };
  }, [batchRuns, suiteDetail]);

  const filteredBatchRuns = useMemo(() => {
    if (runAuditFilter === 'wrong') return batchRuns.filter((r) => r.verdict && !r.verdict.overallCorrect);
    if (runAuditFilter === 'correct') return batchRuns.filter((r) => r.verdict?.overallCorrect);
    return batchRuns;
  }, [batchRuns, runAuditFilter]);

  const persistMudilabCampaign = async (runsToSave: MudilabRunTrace[], isAuto = false) => {
    if (runsToSave.length === 0) return;
    const modelsLabel = Array.from(new Set(runsToSave.map((r) => r.model))).join(' + ');
    const suiteTitle = suiteDetail?.title || selectedSuiteId;
    const aggregates = aggregateStrategyRuns(runsToSave);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const fileId = `mudilab_${selectedSuiteId}_${stamp}`;
    const candidates = aggregates.map((a) => {
      const groupRuns = runsToSave.filter(
        (r) => `${r.executionTarget}::${r.cloudProvider || 'local'}::${r.model}::${r.strategyId}` === a.groupKey
      );
      const inferredMethod =
        groupRuns.map((r) => r.energy?.method).find((m) => m && m !== 'unavailable') || null;
      const ecpcRounded = a.ecpcJ != null ? Number(a.ecpcJ.toFixed(2)) : null;
      const meanRounded = a.meanEnergyJ != null ? Number(a.meanEnergyJ.toFixed(2)) : null;
      const meanIncRounded = a.meanIncrementalEnergyJ != null ? Number(a.meanIncrementalEnergyJ.toFixed(2)) : null;
      const ecpcIncrementalJ = a.ecpcIncrementalJ != null ? Number(a.ecpcIncrementalJ.toFixed(2)) : null;
      const grossJPerOutputToken =
        a.grossJPerOutputToken != null ? Number(a.grossJPerOutputToken.toFixed(4)) : null;
      const incrementalJPerOutputToken =
        a.incrementalJPerOutputToken != null ? Number(a.incrementalJPerOutputToken.toFixed(4)) : null;
      return {
        id: a.groupKey,
        label: `${a.model} · ${a.strategyId}`,
        modelName: a.model,
        executionTarget: a.executionTarget === 'cloud_model' ? 'cloud_model' : 'local_ollama',
        accuracyPct: a.accuracyScored !== null && a.accuracyScored !== undefined ? Number((a.accuracyScored * 100).toFixed(1)) : null,
        accuracyScored: a.accuracyScored !== undefined ? a.accuracyScored : null,
        coverage: a.measuredEnergyCoverage ?? null,
        totalAttempts: a.n,
        completedCount: a.completedCount,
        failedBeforeInferenceCount: a.failedBeforeInferenceCount,
        scoredCount: a.scoredCount,
        correctCount: a.correct,
        meanGrossEnergyJ: meanRounded,
        meanEnergyPerAttemptJ: meanRounded,
        meanIncrementalEnergyJ: meanIncRounded,
        ecpcGrossJ: ecpcRounded,
        ecpcIncrementalJ,
        correctOnlyMeanGrossJ: a.correctOnlyMeanGrossJ != null ? Number(a.correctOnlyMeanGrossJ.toFixed(2)) : null,
        correctOnlyMeanIncrementalJ: a.correctOnlyMeanIncrementalJ != null ? Number(a.correctOnlyMeanIncrementalJ.toFixed(2)) : null,
        grossJPerOutputToken,
        incrementalJPerOutputToken,
        energyPerOutputTokenCorrectResponsesJ: grossJPerOutputToken,
        meanLatencyMs: a.meanLatencyMs != null ? Math.round(a.meanLatencyMs) : null,
        medianLatencyMs: a.medianLatencyMs != null ? Math.round(a.medianLatencyMs) : null,
        p95LatencyMs: a.p95LatencyMs != null ? Math.round(a.p95LatencyMs) : null,
        energyDomain: a.energyDomain,
        domain: a.energyDomain,
        energyMethod: inferredMethod,
        ci95Accuracy: a.ci95,
        isOnFrontier: a.isOnPareto
      };
    });
    const payload = {
      fileId,
      reportKind: 'mudilab_batch',
      type: 'mudilab_sut_campaign',
      title: `NCAS · ${suiteTitle} — ${modelsLabel} (${runsToSave.length} run)`,
      modelName: modelsLabel,
      suiteId: selectedSuiteId,
      suiteTitle,
      model: modelsLabel,
      savedAtUtc: new Date().toISOString(),
      summary: aggregates,
      aggregates,
      candidates,
      runs: runsToSave
    };
    const saved = await OllamaService.persistResultFile(payload, serverConfig.sensorBridgeHost);
    if (saved.fileId) {
      setSaveMessage(
        isIt
          ? `${isAuto ? 'Auto-salvato' : 'Salvato'} in Results Viewer (${saved.fileId}) · cartella casualwatt_v2_runs/ui_results/`
          : `${isAuto ? 'Auto-saved' : 'Saved'} to Results Viewer (${saved.fileId}) · casualwatt_v2_runs/ui_results/`
      );
    } else if (!isAuto) {
      setSaveMessage(
        isIt
          ? 'Impossibile salvare su /api/results (usa Export JSON/CSV).'
          : 'Could not save to /api/results (use Export JSON/CSV).'
      );
    }
  };

  const handleSaveBatchToResults = async () => {
    await persistMudilabCampaign(batchRuns, false);
  };

  // Oracle Probe handler
  const handleRunProbe = async () => {
    if (!probeTargetVar || !probeTargetState) return;
    setProbeLoading(true);
    setProbeError(null);
    try {
      const inputVars: Record<string, string> = {};
      for (const pair of probePairs) {
        if (pair.variable && pair.state) inputVars[pair.variable] = pair.state;
      }
      const res = await probeMudilabOracle({
        suiteId: selectedSuiteId,
        networkVariant,
        label: probeLabel,
        inputVars,
        outputVar: probeTargetVar,
        outputVal: probeTargetState
      });
      setProbeResult(res);
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : 'Oracle probe failed');
    } finally {
      setProbeLoading(false);
    }
  };

  // External Dataset Certifier handler
  const handleReadFile = (file: File | undefined, setter: (v: string) => void) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setter(String(reader.result || ''));
    reader.readAsText(file);
  };

  const handleCertifyExternal = async (save: boolean) => {
    if (!extBifText.trim()) {
      setExtError(isIt ? 'Inserisci o carica un file .bif valido.' : 'Provide or upload a valid .bif file.');
      return;
    }
    setExtCertifying(true);
    setExtError(null);
    setExtResult(null);
    try {
      const res = await certifyExternalDataset({
        suiteName: extSuiteName.trim() || 'custom_bn',
        bifText: extBifText,
        csvText: extCsvText.trim() || null,
        save
      });
      setExtResult(res);
      if (res.ok && res.saved) {
        await loadOverview();
        if (res.suiteId) setSelectedSuiteId(res.suiteId);
      }
    } catch (err) {
      setExtError(err instanceof Error ? err.message : 'Certification failed');
    } finally {
      setExtCertifying(false);
    }
  };

  // Filtered bug records
  const filteredBugs = useMemo(() => {
    if (!overview) return [];
    const q = bugSearch.trim().toLowerCase();
    return overview.originalBugAudit.filter((b) => {
      if (bugSeverity !== 'all' && b.severity !== bugSeverity) return false;
      if (!q) return true;
      return (
        b.id.toLowerCase().includes(q) ||
        b.file.toLowerCase().includes(q) ||
        b.symptom.toLowerCase().includes(q) ||
        b.rootCause.toLowerCase().includes(q) ||
        b.fixApplied.toLowerCase().includes(q)
      );
    });
  }, [overview, bugSearch, bugSeverity]);

  const subTabs: Array<{ id: SubView; label: string; icon: React.ReactNode }> = [
    {
      id: 'ab_bench',
      label: isIt ? 'Banco A/B (No-NCAS vs NCAS)' : 'A/B Bench (Direct vs NCAS)',
      icon: <GitCompare className="w-3.5 h-3.5" />
    },
    {
      id: 'batch_pareto',
      label: isIt ? 'Campagna SLM vs Cloud & Pareto' : 'SLM vs Cloud Campaign & Pareto',
      icon: <FlaskConical className="w-3.5 h-3.5" />
    },
    {
      id: 'evaluator_audit',
      label: isIt ? 'Verifica Valutatore CasualWatt' : 'CasualWatt Evaluator Audit',
      icon: <ClipboardCheck className="w-3.5 h-3.5" />
    },
    {
      id: 'datasets_certifier',
      label: isIt ? 'Batterie & Certificatore GT' : 'Suites & GT Certifier',
      icon: <Database className="w-3.5 h-3.5" />
    },
    {
      id: 'bug_register',
      label: isIt ? 'Registro Bug Originali' : 'Original Bug Register',
      icon: <Bug className="w-3.5 h-3.5" />
    },
    {
      id: 'thesis_report',
      label: isIt ? 'Relazione & Audit 321 Run' : 'Report & 321-Run Audit',
      icon: <BookOpen className="w-3.5 h-3.5" />
    },
    {
      id: 'generalization',
      label: isIt ? 'Estensioni: SCM & SMT' : 'Generalization: SCM & SMT',
      icon: <Layers className="w-3.5 h-3.5" />
    }
  ];

  const formatExtracted = (v: MudilabRunTrace['verdict']) => {
    if (!v) return '—';
    if (v.extractedLower != null && v.extractedUpper != null) {
      return `[${v.extractedLower.toFixed(4)}, ${v.extractedUpper.toFixed(4)}]`;
    }
    if (v.extractedProbability != null) {
      return `${v.extractedProbability.toFixed(4)}${v.extractedDecision ? ` (${v.extractedDecision})` : ''}`;
    }
    return v.extractedDecision || 'none';
  };

  const renderTraceCard = (title: string, trace: MudilabRunTrace | null, accent: 'cyan' | 'amber') => {
    const headerAccent =
      trace?.track === 'C0'
        ? 'text-rose-400'
        : accent === 'cyan'
          ? 'text-cyan-400'
          : 'text-amber-400';

    return (
      <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-800">
          <div>
            <div className={`text-xs font-mono uppercase tracking-wider font-semibold ${headerAccent}`}>{title}</div>
            {trace && (
              <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                {trace.model} · {trace.strategyId} · Track {trace.track} · caller={trace.toolCaller}
              </div>
            )}
          </div>
          {trace && (
            <div className="text-right font-mono text-xs">
              {trace.verdict ? (
                <span
                  className={`inline-flex items-center gap-1 font-bold ${
                    trace.verdict.overallCorrect ? 'text-emerald-400' : 'text-rose-400'
                  }`}
                >
                  {trace.verdict.overallCorrect ? (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  ) : (
                    <XCircle className="w-3.5 h-3.5" />
                  )}
                  {trace.verdict.overallCorrect ? 'CORRECT' : trace.verdict.failureCategory.toUpperCase()}
                </span>
              ) : (
                <span className="text-slate-400">FREE QUERY</span>
              )}
            </div>
          )}
        </div>

        {!trace ? (
          <div className="py-10 text-center text-xs text-slate-500 font-mono">
            {isIt ? 'Nessuna esecuzione ancora avviata.' : 'No execution run yet.'}
          </div>
        ) : (
          <>
            {/* Compact numeric telemetry strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono tabular-nums">
              <div className="bg-slate-950/90 border border-slate-800 rounded-lg px-2.5 py-2">
                <div className="text-[10px] text-slate-500 uppercase">Energy</div>
                <div className="text-slate-100 font-bold">
                  {trace.energy.grossJ != null ? `${trace.energy.grossJ.toFixed(2)} J` : 'Non disponibile'}
                </div>
                <div className="text-[10px] text-slate-500">{trace.energy.domain}</div>
              </div>
              <div className="bg-slate-950/90 border border-slate-800 rounded-lg px-2.5 py-2">
                <div className="text-[10px] text-slate-500 uppercase">Latency</div>
                <div className="text-slate-100 font-bold">{trace.totalLatencyMs.toFixed(0)} ms</div>
                <div className="text-[10px] text-slate-500">{trace.steps.length} step(s)</div>
              </div>
              <div className="bg-slate-950/90 border border-slate-800 rounded-lg px-2.5 py-2">
                <div className="text-[10px] text-slate-500 uppercase">Tokens</div>
                <div className="text-slate-100 font-bold">
                  {trace.totalPromptTokens} / {trace.totalCompletionTokens}
                </div>
                <div className="text-[10px] text-slate-500">in / out</div>
              </div>
              <div className="bg-slate-950/90 border border-slate-800 rounded-lg px-2.5 py-2">
                <div className="text-[10px] text-slate-500 uppercase">Oracle Diff</div>
                <div className="text-slate-100 font-bold">
                  {trace.verdict?.absError != null ? trace.verdict.absError.toExponential(2) : '—'}
                </div>
                <div className="text-[10px] text-slate-500">
                  {trace.isSimulated
                    ? 'DRY-RUN'
                    : (() => {
                        const d = getQualityDisplayDescriptor(
                          normalizeRawQualityStatus(trace.energy.rawStatus || trace.energy.qualityBadge),
                          lang,
                          {
                            isSimulated: trace.isSimulated,
                            domain: trace.energy.domain,
                            method: trace.energy.method
                          }
                        );
                        return `${d.qualityLabel} · ${d.provenanceLabel}`;
                      })()}
                </div>
              </div>
            </div>

            {/* Transparent CasualWatt Evaluator Audit Box */}
            {trace.verdict && (
              <div className="bg-slate-950/85 border border-slate-800 rounded-lg p-3 space-y-1.5 text-[11px] font-mono">
                <div className="flex flex-wrap items-center justify-between gap-2 text-slate-400">
                  <span className="uppercase text-[10px] text-emerald-400 font-semibold">
                    {isIt ? 'Audit Valutatore CasualWatt' : 'CasualWatt Evaluator Audit'}
                    {trace.verdict.oracleVersion ? ` · ${trace.verdict.oracleVersion}` : ''}
                  </span>
                  <span>
                    mode={trace.verdict.evaluationMode || 'tool_assisted'} · tol=
                    {trace.verdict.toleranceUsed ?? 0.0005}
                    {trace.toolInvocationMode ? ` · tool_mode=${trace.toolInvocationMode}` : ''}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 tabular-nums">
                  <div className="text-slate-300">
                    GT: <strong className="text-slate-100">{trace.verdict.expectedSummary || '—'}</strong>
                  </div>
                  <div className="text-slate-300">
                    {isIt ? 'Estratto' : 'Parsed'}:{' '}
                    <strong className={trace.verdict.numberOk ? 'text-emerald-400' : 'text-rose-400'}>
                      {formatExtracted(trace.verdict)}
                    </strong>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-[10px] text-slate-400 pt-1 border-t border-slate-800/70">
                  <span
                    className={
                      trace.verdict.labelOk === null
                        ? 'text-slate-500'
                        : trace.verdict.labelOk
                          ? 'text-emerald-400'
                          : 'text-rose-400'
                    }
                  >
                    label={trace.verdict.labelOk === null ? 'N/A' : trace.verdict.labelOk ? 'PASS' : 'FAIL'}
                  </span>
                  <span
                    className={
                      trace.verdict.mappingOk === null
                        ? 'text-slate-500'
                        : trace.verdict.mappingOk
                          ? 'text-emerald-400'
                          : 'text-rose-400'
                    }
                  >
                    mapping={trace.verdict.mappingOk === null ? 'N/A' : trace.verdict.mappingOk ? 'PASS' : 'FAIL'}
                  </span>
                  <span
                    className={
                      trace.verdict.toolOk === null
                        ? 'text-slate-500'
                        : trace.verdict.toolOk
                          ? 'text-emerald-400'
                          : 'text-rose-400'
                    }
                  >
                    tool={trace.verdict.toolOk === null ? 'N/A' : trace.verdict.toolOk ? 'PASS' : 'FAIL'}
                  </span>
                  <span className={trace.verdict.numberOk ? 'text-emerald-400' : 'text-rose-400'}>
                    number={trace.verdict.numberOk ? 'PASS' : 'FAIL'}
                  </span>
                  {trace.verdict.decisionOk !== null && (
                    <span className={trace.verdict.decisionOk ? 'text-emerald-400' : 'text-rose-400'}>
                      decision={trace.verdict.decisionOk ? 'PASS' : 'FAIL'}
                    </span>
                  )}
                </div>
                {trace.verdict.notes.length > 0 && (
                  <div className="text-[10px] text-amber-300">{trace.verdict.notes.join(' · ')}</div>
                )}
              </div>
            )}

            {/* Structured Grounding & Tool Call Trace */}
            <div className="bg-slate-950/75 border border-slate-800 rounded-lg p-3 space-y-2 text-xs font-mono">
              {trace.track !== 'C0' && (
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px]">
                  <span className="text-slate-400">
                    label: <strong className="text-slate-100">{trace.predictedLabel || '—'}</strong>
                  </span>
                  <span className="text-slate-400">
                    input: <strong className="text-slate-200">{JSON.stringify(trace.predictedInput)}</strong>
                  </span>
                  <span className="text-slate-400">
                    target: <strong className="text-slate-200">{JSON.stringify(trace.predictedTarget)}</strong>
                  </span>
                </div>
              )}

              {trace.adjustments.length > 0 && (
                <div className="text-[11px] text-amber-300/90">
                  normalizer: {trace.adjustments.join(' · ')}
                </div>
              )}

              <div className="space-y-1">
                <div className="text-[10px] uppercase text-slate-500">
                  Tool Calls ({trace.toolCalls.length})
                </div>
                {trace.track === 'C0' ? (
                  <div className="text-[11px] text-slate-400">
                    {isIt
                      ? 'Baseline diretta senza NCAS (nessun tool disponibile al modello).'
                      : 'Direct baseline without NCAS (no causal tool exposed to model).'}
                  </div>
                ) : trace.toolCalls.length === 0 ? (
                  <div className="text-[11px] text-rose-400">
                    {isIt ? 'Nessun tool invocato (tool_not_called)' : 'No tool invoked (tool_not_called)'}
                  </div>
                ) : (
                  trace.toolCalls.map((tc, idx) => (
                    <div key={idx} className="text-[11px] flex flex-wrap items-center gap-2 text-slate-300">
                      <span
                        className={tc.caller === 'llm' ? 'text-cyan-400 font-semibold' : 'text-amber-400 font-semibold'}
                      >
                        [{tc.caller.toUpperCase()}]
                      </span>
                      <span className="text-white font-semibold">{tc.name}</span>
                      <span className={tc.ok ? 'text-emerald-400' : 'text-rose-400'}>
                        {tc.ok ? 'OK' : `ERR: ${tc.error || 'failed'}`}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Step timeline */}
            <div className="space-y-1">
              <div className="text-[10px] font-mono uppercase text-slate-500">
                {isIt ? 'Sequenza Passi' : 'Step Timeline'}
              </div>
              <div className="divide-y divide-slate-800/70 border border-slate-800 rounded-lg bg-slate-950/60">
                {trace.steps.map((st, idx) => (
                  <div key={idx} className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px] font-mono">
                    <span className="text-slate-200 truncate">
                      {idx + 1}. {st.name}
                    </span>
                    <span className="text-slate-400 shrink-0 tabular-nums">
                      {st.latencyMs.toFixed(0)} ms · {st.promptTokens}/{st.completionTokens} tok
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* B4 Generated Python Code */}
            {trace.generatedCode && (
              <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-[10px] font-mono uppercase text-slate-400">
                  <span>{isIt ? 'Codice Python Generato (B4 · pgmpy)' : 'Generated Python Code (B4 · pgmpy)'}</span>
                  <span className="text-cyan-400">{trace.codegenEngine || 'sandbox'}</span>
                </div>
                <pre className="text-[11px] font-mono text-cyan-200 overflow-x-auto whitespace-pre-wrap leading-relaxed">
                  {trace.generatedCode}
                </pre>
              </div>
            )}

            {/* B5 / B6 Reasoning-First, Semantic Verifier & Cascade Telemetry */}
            {(trace.reasoningSummary || (trace.semanticWarnings && trace.semanticWarnings.length > 0) || trace.cascadeEscalated) && (
              <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono uppercase text-slate-400">
                  <span>
                    {isIt ? 'Verifica Simbolica & Cascade (B5/B6)' : 'Symbolic Verifier & Cascade (B5/B6)'}
                  </span>
                  {trace.cascadeEscalated && (
                    <span className="text-amber-300 tabular-nums">
                      {isIt ? 'Escalation Cascade →' : 'Cascade Escalated →'} {trace.cascadeEscalationModel || 'fallback'}
                    </span>
                  )}
                </div>
                {trace.reasoningSummary && (
                  <p className="text-[11px] font-mono text-slate-300 whitespace-pre-wrap leading-relaxed">
                    {trace.reasoningSummary}
                  </p>
                )}
                {trace.semanticWarnings && trace.semanticWarnings.length > 0 && (
                  <div className="border-t border-slate-800 pt-2 space-y-1">
                    <div className="text-[10px] font-mono uppercase text-amber-400">
                      {isIt ? 'Segnalazioni Verificatore Semantico' : 'Semantic Verifier Warnings'}
                    </div>
                    {trace.semanticWarnings.map((w, idx) => (
                      <div key={idx} className="text-[11px] font-mono text-amber-300/90 leading-snug">
                        • {w}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Final Answer */}
            <div className="bg-slate-950 border border-slate-800 rounded-lg p-3">
              <div className="text-[10px] font-mono uppercase text-slate-500 mb-1">
                {isIt ? 'Risposta Finale SUT' : 'Final SUT Output'}
              </div>
              <p className="text-xs text-slate-200 whitespace-pre-wrap leading-relaxed">{trace.finalAnswer}</p>
            </div>
          </>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Compact Top Header */}
      <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-4 sm:p-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-400">
              <span className="text-emerald-400 font-semibold">BLACK-BOX SUT</span>
              <span>·</span>
              <span>mudilab_sut/</span>
              <span>·</span>
              <span>
                engine: <strong className="text-slate-200">{overview?.engineBackend || 'exact_ve'}</strong>
              </span>
              {activeNetwork && (
                <>
                  <span>·</span>
                  <span>
                    SHA-256: <strong className="text-slate-200">{activeNetwork.sha256.slice(0, 12)}</strong>
                  </span>
                </>
              )}
            </div>
            <h1 className="text-lg sm:text-xl font-bold text-white tracking-tight">
              {isIt
                ? 'NCAS SUT · Verifica Funzionale, Audit Valutatore & Confronto SLM vs Cloud'
                : 'NCAS SUT · Functional Verification, Evaluator Audit & SLM vs Cloud Study'}
            </h1>
            <p className="text-xs text-slate-400 max-w-3xl">
              {isIt
                ? 'Verifica prima il funzionamento di NCAS e l’accuratezza del valutatore CasualWatt, poi confronta Senza NCAS (C0) vs Con NCAS (Track A LLM Tools / Track B Python) tra SLM locali e modelli Cloud.'
                : 'Verify NCAS execution and CasualWatt evaluator accuracy first, then benchmark Without NCAS (C0) vs With NCAS (Track A LLM Tools / Track B Python) across local SLMs and Cloud models.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void loadOverview()}
              disabled={loadingOverview}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-950 text-xs font-medium text-slate-200 hover:border-emerald-500/50 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingOverview ? 'animate-spin' : ''}`} />
              {isIt ? 'Aggiorna Catalogo' : 'Refresh Catalog'}
            </button>
            {onOpenResultsViewer && (
              <button
                type="button"
                onClick={onOpenResultsViewer}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-950 text-xs font-medium text-slate-200 hover:border-emerald-500/50 cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5 text-emerald-400" />
                Results Viewer
              </button>
            )}
          </div>
        </div>

        {/* Sub-view navigation bar */}
        <div className="mt-4 pt-3 border-t border-slate-800 flex items-center gap-1.5 overflow-x-auto">
          {subTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubView(tab.id)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                subView === tab.id
                  ? 'bg-emerald-500 text-slate-950'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/70'
              }`}
            >
              {tab.icon}
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {overviewError && (
        <div className="bg-rose-950/40 border border-rose-500/40 rounded-xl px-4 py-3 text-xs text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{overviewError}</span>
        </div>
      )}

      {/* Compact llama-server Auto-Launcher & Purpose Strip */}
      <LlamaServerControlCard
        lang={lang}
        installedOllamaModels={serverConfig.availableModels || []}
        variant="compact"
        onStatusChange={setLlamaServerStatus}
      />

      {/* Shared Suite & Network Variant Strip for Interactive Views */}
      {(subView === 'ab_bench' || subView === 'batch_pareto' || subView === 'evaluator_audit') && overview && (
        <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-4 grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="md:col-span-2">
            <label className="block text-[11px] font-mono uppercase text-slate-400 mb-1">
              {isIt ? 'Batteria Certificata' : 'Certified Suite'}
            </label>
            <select
              value={selectedSuiteId}
              onChange={(e) => setSelectedSuiteId(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
            >
              {overview.suites.map((s) => (
                <option key={s.suiteId} value={s.suiteId}>
                  {s.title} ({s.totalTasks} task)
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-mono uppercase text-slate-400 mb-1">
              {isIt ? 'Variante Rete BIF (Anti-Memorizzazione)' : 'BIF Network Variant (Anti-Memorization)'}
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setNetworkVariant('base')}
                className={`py-2 rounded-lg text-xs font-mono font-semibold border cursor-pointer ${
                  networkVariant === 'base'
                    ? 'bg-emerald-500/15 border-emerald-500/60 text-emerald-300'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                base
              </button>
              <button
                type="button"
                onClick={() => setNetworkVariant('perturbed')}
                className={`py-2 rounded-lg text-xs font-mono font-semibold border cursor-pointer ${
                  networkVariant === 'perturbed'
                    ? 'bg-amber-500/15 border-amber-500/60 text-amber-300'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                perturbed (Dir1)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* SUB-VIEW 1: LIVE A/B BENCH (NO-MUDILAB vs MUDILAB / SLM vs CLOUD) */}
      {/* ================================================================= */}
      {subView === 'ab_bench' && overview && (
        <div className="space-y-4">
          <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-4 space-y-4">
            <div className="grid grid-cols-1 lg:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-mono uppercase text-slate-400 mb-1">
                  {isIt ? 'Filtro Ramo Causale' : 'Causal Branch Filter'}
                </label>
                <select
                  value={branchFilter}
                  onChange={(e) => {
                    const next = e.target.value as 'all' | MudilabBranch;
                    setBranchFilter(next);
                    const nextList = (suiteDetail?.tasks || []).filter((t) => {
                      if (next !== 'all' && t.ramo !== next) return false;
                      if (difficultyFilter !== 'all' && t.difficulty !== difficultyFilter) return false;
                      return true;
                    });
                    if (nextList.length > 0) handleSelectTask(nextList[0].taskId);
                  }}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-100"
                >
                  <option value="all">{isIt ? 'Tutti i 4 rami' : 'All 4 branches'}</option>
                  {(Object.keys(BRANCH_LABELS) as MudilabBranch[]).map((b) => (
                    <option key={b} value={b}>
                      {BRANCH_LABELS[b][lang]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-mono uppercase text-slate-400 mb-1">
                  {isIt ? 'Livello Difficoltà' : 'Difficulty Tier'}
                </label>
                <select
                  value={difficultyFilter}
                  onChange={(e) => {
                    const next = e.target.value as 'all' | MudilabDifficulty;
                    setDifficultyFilter(next);
                    const nextList = (suiteDetail?.tasks || []).filter((t) => {
                      if (branchFilter !== 'all' && t.ramo !== branchFilter) return false;
                      if (next !== 'all' && t.difficulty !== next) return false;
                      return true;
                    });
                    if (nextList.length > 0) handleSelectTask(nextList[0].taskId);
                  }}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-100"
                >
                  <option value="all">
                    {isIt ? 'Tutti i livelli' : 'All difficulty tiers'} ({suiteDetail?.tasks.length || 0})
                  </option>
                  {(['L1_easy', 'L2_medium', 'L3_hard'] as MudilabDifficulty[]).map((d) => (
                    <option key={d} value={d}>
                      {DIFFICULTY_LABELS[d][lang]} ({suiteDetail?.difficultyCounts?.[d] ?? (suiteDetail?.tasks.filter((t) => t.difficulty === d).length || 0)})
                    </option>
                  ))}
                </select>
              </div>

              <div className="lg:col-span-2">
                <label className="block text-[11px] font-mono uppercase text-slate-400 mb-1">
                  {isIt ? 'Query Certificata dal Benchmark' : 'Certified Benchmark Query'}{' '}
                  {loadingSuite && <span className="text-slate-500">(loading...)</span>}
                </label>
                <select
                  value={selectedTask?.taskId || selectedTaskId}
                  onChange={(e) => handleSelectTask(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-xs font-mono text-slate-100"
                >
                  {filteredTasks.map((t) => (
                    <option key={t.taskId} value={t.taskId}>
                      [{t.taskId} · {t.difficultyLabel || t.ramo} · {t.ramo} · {t.networkVariant}] {t.query.slice(0, 95)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                <label className="text-[11px] font-mono uppercase text-slate-400">
                  {isIt ? 'Testo della Query (modificabile per test liberi)' : 'Query Prompt (editable for free-form tests)'}
                </label>
                {selectedTask && !useCustomOnly && (
                  <span className="text-[11px] font-mono text-emerald-400">
                    {selectedTask.difficultyLabel ? `${selectedTask.difficultyLabel} · ` : ''}GT: {selectedTask.expectedLabel} · target {selectedTask.targetVariable}={selectedTask.targetState} ·{' '}
                    {selectedTask.expectedProbability != null
                      ? `P=${selectedTask.expectedProbability.toFixed(6)}`
                      : selectedTask.expectedLower != null
                        ? `[${selectedTask.expectedLower.toFixed(4)}, ${selectedTask.expectedUpper?.toFixed(4)}]`
                        : selectedTask.expectedDecision}
                  </span>
                )}
              </div>
              <textarea
                rows={2}
                value={customQuery}
                onChange={(e) => {
                  setCustomQuery(e.target.value);
                  if (selectedTask && e.target.value !== selectedTask.query) {
                    setUseCustomOnly(true);
                  }
                }}
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-emerald-500"
              />
            </div>

            {/* Compact Local Ollama Detection & Custom Tag Strip */}
            <div className="pt-2 border-t border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 bg-slate-950/60 border rounded-lg px-3 py-2.5">
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                <span className={serverConfig.isConnected ? 'text-emerald-400 font-semibold' : 'text-amber-400 font-semibold'}>
                  {serverConfig.isConnected
                    ? isIt
                      ? `OLLAMA LIVE (${serverConfig.availableModels.length} modelli)`
                      : `OLLAMA LIVE (${serverConfig.availableModels.length} models)`
                    : isIt
                      ? `OLLAMA OFFLINE (${serverConfig.host})`
                      : `OLLAMA OFFLINE (${serverConfig.host})`}
                </span>
                <span className="text-slate-500">·</span>
                <span className="text-slate-400">
                  {serverConfig.isConnected
                    ? isIt
                      ? 'Chiamata diretta dal browser a Ollama locale'
                      : 'Direct browser calls to local Ollama'
                    : isIt
                      ? 'Puoi comunque selezionare un SLM locale o collegare Ollama'
                      : 'You can still pick a local SLM or connect Ollama'}
                </span>
                {onRefreshConnection && (
                  <button
                    type="button"
                    onClick={onRefreshConnection}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 bg-slate-900 hover:border-cyan-400/60 text-[11px] text-slate-200 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3 text-cyan-400" />
                    {isIt ? 'Rileva Ollama' : 'Detect Ollama'}
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={newLocalTagInput}
                  onChange={(e) => setNewLocalTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddCustomLocalTag();
                    }
                  }}
                  placeholder={isIt ? 'Tag Ollama (es. gemma3:4b)' : 'Ollama tag (e.g. gemma3:4b)'}
                  className="w-48 bg-slate-900 border border-slate-700 rounded-md px-2 py-1 text-[11px] font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
                />
                <button
                  type="button"
                  onClick={handleAddCustomLocalTag}
                  disabled={!newLocalTagInput.trim()}
                  className="px-2.5 py-1 rounded-md border border-cyan-500/50 bg-cyan-950/40 hover:bg-cyan-900/50 text-[11px] font-mono font-semibold text-cyan-300 cursor-pointer disabled:opacity-40"
                >
                  {isIt ? '+ Aggiungi SLM' : '+ Add SLM'}
                </button>
              </div>
            </div>

            {/* Side-by-side Model + Strategy A vs B Selectors */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-mono uppercase text-cyan-400">
                    {isIt ? 'Configurazione A (es. SLM Locale / Senza NCAS)' : 'Setup A (e.g. Local SLM / No NCAS)'}
                  </label>
                </div>
                <select
                  value={modelAKey}
                  onChange={(e) => setModelAKey(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-xs font-mono text-slate-100"
                >
                  <optgroup label={isIt ? 'SLM Locali (Ollama)' : 'Local SLMs (Ollama)'}>
                    {localOllamaTargets.map((t) => (
                      <option key={t.key} value={t.key}>
                        {t.label}
                      </option>
                    ))}
                  </optgroup>
                  {cloudModelTargets.length > 0 && (
                    <optgroup label={isIt ? 'Modelli Cloud' : 'Cloud Models'}>
                      {cloudModelTargets.map((t) => (
                        <option key={t.key} value={t.key}>
                          {t.label}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  <optgroup label={isIt ? 'Simulatore Dry-Run (Offline)' : 'Dry-Run Simulator (Offline)'}>
                    {dryRunTargets.map((t) => (
                      <option key={t.key} value={t.key}>
                        {t.label}
                      </option>
                    ))}
                  </optgroup>
                </select>
                <select
                  value={strategyA}
                  onChange={(e) => setStrategyA(e.target.value as MudilabStrategyId)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-xs font-mono text-slate-100"
                >
                  {overview.strategies.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title} ({s.llmSteps})
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-[11px] font-mono uppercase text-amber-400">
                    {isIt ? 'Configurazione B (es. Con NCAS o altro Modello)' : 'Setup B (e.g. With NCAS or other Model)'}
                  </label>
                  <label className="flex items-center gap-1.5 text-[11px] font-mono text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={useDifferentModelB}
                      onChange={(e) => setUseDifferentModelB(e.target.checked)}
                      className="accent-emerald-500"
                    />
                    {isIt ? 'Modello B diverso (SLM vs Cloud/SLM)' : 'Different Model B (SLM vs Cloud/SLM)'}
                  </label>
                </div>
                {useDifferentModelB ? (
                  <select
                    value={modelBKey}
                    onChange={(e) => setModelBKey(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-xs font-mono text-slate-100"
                  >
                    <optgroup label={isIt ? 'SLM Locali (Ollama)' : 'Local SLMs (Ollama)'}>
                      {localOllamaTargets.map((t) => (
                        <option key={t.key} value={t.key}>
                          {t.label}
                        </option>
                      ))}
                    </optgroup>
                    {cloudModelTargets.length > 0 && (
                      <optgroup label={isIt ? 'Modelli Cloud' : 'Cloud Models'}>
                        {cloudModelTargets.map((t) => (
                          <option key={t.key} value={t.key}>
                            {t.label}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    <optgroup label={isIt ? 'Simulatore Dry-Run (Offline)' : 'Dry-Run Simulator (Offline)'}>
                      {dryRunTargets.map((t) => (
                        <option key={t.key} value={t.key}>
                          {t.label}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                ) : (
                  <div className="bg-slate-950/70 border border-slate-800 rounded-lg px-2.5 py-2 text-xs font-mono text-slate-400">
                    {isIt ? 'Stesso modello di A:' : 'Same model as A:'} {modelATarget?.label}
                  </div>
                )}
                <select
                  value={strategyB}
                  onChange={(e) => setStrategyB(e.target.value as MudilabStrategyId)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-xs font-mono text-slate-100"
                >
                  {overview.strategies.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title} ({s.llmSteps})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="text-[11px] text-slate-400">
                {isIt
                  ? 'Confronto diretto con Audit Valutatore CasualWatt integrato: controlla subito se il modello migliora con NCAS e se il valutatore legge correttamente il numero.'
                  : 'Direct comparison with built-in CasualWatt Evaluator Audit: inspect immediately whether NCAS helps and how CasualWatt parses and scores the output.'}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={runningAB || !customQuery.trim()}
                  onClick={() => void handleRunAB('singleA')}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-700 bg-slate-950 hover:border-cyan-400/60 text-xs font-semibold text-slate-100 cursor-pointer disabled:opacity-50"
                >
                  <Play className="w-3.5 h-3.5 text-cyan-400" />
                  {isIt ? 'Esegui Solo A' : 'Run A Only'}
                </button>
                <button
                  type="button"
                  disabled={runningAB || !customQuery.trim()}
                  onClick={() => void handleRunAB('compareAB')}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  <GitCompare className="w-3.5 h-3.5" />
                  {runningAB
                    ? isIt
                      ? 'Esecuzione...'
                      : 'Running...'
                    : isIt
                      ? 'Confronta A vs B'
                      : 'Compare A vs B'}
                </button>
              </div>
            </div>

            {abError && (
              <div className="p-3 rounded-lg bg-rose-950/40 border border-rose-500/40 text-xs text-rose-200 font-mono">
                {abError}
              </div>
            )}

            {(runningAB || abLogs.length > 0) && (
              <div className="pt-2 border-t border-slate-800">
                <ExecutionTerminal
                  title="casualwatt-ncas ~ confronto A vs B live stream"
                  logs={abLogs}
                  isRunning={runningAB}
                  progress={abProgress}
                  onClear={() => {
                    setAbLogs([]);
                    setAbProgress(null);
                  }}
                  maxHeight="max-h-52"
                />
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {renderTraceCard(isIt ? 'Risultato Configurazione A' : 'Setup A Result', traceA, 'cyan')}
            {renderTraceCard(isIt ? 'Risultato Configurazione B' : 'Setup B Result', traceB, 'amber')}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* SUB-VIEW 2: MULTI-MODEL (SLM vs SLM / SLM vs CLOUD) & PARETO      */}
      {/* ================================================================= */}
      {subView === 'batch_pareto' && overview && (
        <div className="space-y-4">
          <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-4 space-y-4">
            {/* Row 1: Two Side-by-Side Multi-Select Panels (Modelli Locali vs Modelli Cloud) */}
            {(() => {
              const allLocalTargets = [...localOllamaTargets, ...localDryRunTargets];
              const allCloudTargets = [...cloudModelTargets, ...cloudDryRunTargets];
              const localKeysSet = new Set(allLocalTargets.map((t) => t.key));
              const cloudKeysSet = new Set(allCloudTargets.map((t) => t.key));

              const selectedLocalCount = selectedBatchModelKeys.filter((k) => localKeysSet.has(k)).length;
              const selectedCloudCount = selectedBatchModelKeys.filter((k) => cloudKeysSet.has(k)).length;

              const qLocal = localListFilter.trim().toLowerCase();
              const filteredLocalOllama = qLocal
                ? localOllamaTargets.filter((t) => t.model.toLowerCase().includes(qLocal))
                : localOllamaTargets;
              const filteredLocalDry = qLocal
                ? localDryRunTargets.filter((t) => t.model.toLowerCase().includes(qLocal))
                : localDryRunTargets;

              const qCloud = cloudListFilter.trim().toLowerCase();
              const filteredCloudLive = qCloud
                ? cloudModelTargets.filter(
                    (t) =>
                      t.model.toLowerCase().includes(qCloud) ||
                      (t.cloudProvider || '').toLowerCase().includes(qCloud)
                  )
                : cloudModelTargets;
              const filteredCloudDry = qCloud
                ? cloudDryRunTargets.filter((t) => t.model.toLowerCase().includes(qCloud))
                : cloudDryRunTargets;

              const toggleModelKey = (key: string, checked: boolean) => {
                setSelectedBatchModelKeys((prev) =>
                  checked ? (prev.includes(key) ? prev : [...prev, key]) : prev.filter((k) => k !== key)
                );
              };

              const selectLiveLocalModels = () => {
                const liveKeys = localOllamaTargets
                  .filter((t) => serverConfig.isConnected && serverConfig.availableModels.includes(t.model))
                  .map((t) => t.key);
                const toAdd = liveKeys.length > 0 ? liveKeys : localOllamaTargets.slice(0, 6).map((t) => t.key);
                setSelectedBatchModelKeys((prev) => Array.from(new Set([...prev, ...toAdd])));
              };

              const clearLocalModels = () => {
                setSelectedBatchModelKeys((prev) => prev.filter((k) => !localKeysSet.has(k)));
              };

              const selectAllCloudModels = () => {
                const readyCloud = cloudModelTargets.filter((t) => !t.label.includes('chiave mancante'));
                const toAdd =
                  readyCloud.length > 0
                    ? readyCloud.map((t) => t.key)
                    : cloudDryRunTargets.map((t) => t.key);
                setSelectedBatchModelKeys((prev) => Array.from(new Set([...prev, ...toAdd])));
              };

              const clearCloudModels = () => {
                setSelectedBatchModelKeys((prev) => prev.filter((k) => !cloudKeysSet.has(k)));
              };

              const applyMultiScale16Preset = () => {
                const preferredLocalTags = [
                  'hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest',
                  'qwen2.5:1.5b',
                  'llama3.2:3b',
                  'llama3.2:3b-instruct-q4_K_M',
                  'phi3:mini',
                  'qwen2.5:7b'
                ];
                const pickedLocals = preferredLocalTags
                  .map((tag) => localOllamaTargets.find((t) => t.model === tag)?.key)
                  .filter(Boolean) as string[];
                const exactCloudSpecs: Array<{ provider: string; model: string }> = [
                  { provider: 'openrouter', model: 'nvidia/nemotron-3.5-super-vl:free' },
                  { provider: 'groq', model: 'llama-3.1-8b-instant' },
                  { provider: 'nvidia', model: 'nvidia/nemotron-3.5-super-vl-120b-a12b' },
                  { provider: 'nvidia', model: 'thinkingmachines/inkling-2-small' },
                  { provider: 'nvidia', model: 'mistralai/mistral-large-4-1t-a52b' },
                  { provider: 'gemini', model: 'gemini-2.5-flash' }
                ];
                const pickedCloudKeys: string[] = [];
                for (const spec of exactCloudSpecs) {
                  const found = cloudModelTargets.find(
                    (t) =>
                      t.cloudProvider === spec.provider &&
                      t.model === spec.model &&
                      !t.label.includes('chiave mancante')
                  );
                  if (found) pickedCloudKeys.push(found.key);
                }
                if (pickedCloudKeys.length === 0) {
                  for (const pid of ['openrouter', 'groq', 'nvidia', 'gemini']) {
                    const firstReady = cloudModelTargets.find(
                      (t) => t.cloudProvider === pid && !t.label.includes('chiave mancante')
                    );
                    if (firstReady) pickedCloudKeys.push(firstReady.key);
                  }
                }
                const nextKeys = [...pickedLocals, ...pickedCloudKeys];
                if (nextKeys.length > 0) setSelectedBatchModelKeys(nextKeys);
                setBatchStrategies(['C0_direct_llm', 'A2_llm_tools_typed', 'B1_py_number_only', 'B3_py_single_pass']);
                setBatchSubset('16');
              };

              const applyPhase1B3Preset = () => {
                const phase1Tags = ['qwen3.5:4b', 'qwen3-vl:8b'];
                const picked = phase1Tags
                  .map((tag) => localOllamaTargets.find((t) => t.model === tag)?.key || `local_ollama::local::${tag}`);
                setSelectedBatchModelKeys(picked);
                setBatchStrategies(['B3_py_single_pass']);
                setBatchSubset('16');
              };

              const applyPhase2B4Preset = () => {
                const phase2LocalTags = ['qwen3.5:4b', 'qwen3:14b', 'nemotron-3-nano:4b'];
                const pickedLocals = phase2LocalTags
                  .map((tag) => localOllamaTargets.find((t) => t.model === tag)?.key || `local_ollama::local::${tag}`);
                const nemotron120b =
                  cloudModelTargets.find(
                    (t) =>
                      t.cloudProvider === 'nvidia' &&
                      t.model === 'nvidia/nemotron-3.5-super-vl-120b-a12b' &&
                      !t.label.includes('chiave mancante')
                  ) ||
                  cloudModelTargets.find(
                    (t) =>
                      t.cloudProvider === 'openrouter' &&
                      t.model === 'nvidia/nemotron-3.5-super-vl:free' &&
                      !t.label.includes('chiave mancante')
                  ) ||
                  cloudModelTargets.find(
                    (t) => t.cloudProvider === 'nvidia' && t.model === 'nvidia/nemotron-3.5-super-vl-120b-a12b'
                  );
                const nextKeys = nemotron120b ? [...pickedLocals, nemotron120b.key] : pickedLocals;
                setSelectedBatchModelKeys(nextKeys);
                setBatchStrategies(['B4_py_pgmpy_codegen']);
                setBatchSubset('16');
              };

              const applyPhase3B5B6Preset = () => {
                const phase3LocalTags = ['qwen3.5:4b', 'nemotron-3-nano:4b'];
                const pickedLocals = phase3LocalTags
                  .map((tag) => localOllamaTargets.find((t) => t.model === tag)?.key || `local_ollama::local::${tag}`);
                setSelectedBatchModelKeys(pickedLocals);
                setBatchStrategies(['B3_py_single_pass', 'B5_py_constrained_verified', 'B6_py_energy_cascade']);
                setBatchSubset('16');
              };

              return (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-mono uppercase text-slate-400">
                        {isIt
                          ? '1. Seleziona uno o più Modelli da Confrontare (Locali e/o Cloud)'
                          : '1. Select One or More Models to Compare (Local and/or Cloud)'}
                      </span>
                      <button
                        type="button"
                        onClick={applyMultiScale16Preset}
                        className="px-2 py-0.5 rounded border border-cyan-500/40 bg-cyan-950/30 hover:bg-cyan-900/40 text-[10px] font-mono text-cyan-300 cursor-pointer"
                      >
                        {isIt
                          ? 'Preset PC Locale (6 SLM) + Cloud (16 task)'
                          : 'Local PC Preset (6 SLMs) + Cloud (16 tasks)'}
                      </button>
                      <button
                        type="button"
                        onClick={applyPhase1B3Preset}
                        className="px-2 py-0.5 rounded border border-amber-500/40 bg-amber-950/30 hover:bg-amber-900/40 text-[10px] font-mono text-amber-300 cursor-pointer"
                      >
                        {isIt
                          ? 'Fase 1: qwen3.5:4b & qwen3-vl:8b su B3'
                          : 'Phase 1: qwen3.5:4b & qwen3-vl:8b on B3'}
                      </button>
                      <button
                        type="button"
                        onClick={applyPhase2B4Preset}
                        className="px-2 py-0.5 rounded border border-emerald-500/40 bg-emerald-950/30 hover:bg-emerald-900/40 text-[10px] font-mono text-emerald-300 cursor-pointer"
                      >
                        {isIt
                          ? 'Fase 2: Test B4 (Qwen3.5/14B + Nemotron 4B & 120B)'
                          : 'Phase 2: Test B4 (Qwen3.5/14B + Nemotron 4B & 120B)'}
                      </button>
                      <button
                        type="button"
                        onClick={applyPhase3B5B6Preset}
                        className="px-2 py-0.5 rounded border border-violet-500/40 bg-violet-950/30 hover:bg-violet-900/40 text-[10px] font-mono text-violet-300 cursor-pointer"
                      >
                        {isIt
                          ? 'Fase 3: Test B5 & B6 (Constrained + Cascade)'
                          : 'Phase 3: Test B5 & B6 (Constrained + Cascade)'}
                      </button>
                    </div>
                    <div className="flex items-center gap-3 text-[11px] font-mono tabular-nums">
                      <span className="text-cyan-400">
                        {isIt ? 'Locali:' : 'Local:'} <strong>{selectedLocalCount}</strong>
                      </span>
                      <span className="text-emerald-400">
                        Cloud: <strong>{selectedCloudCount}</strong>
                      </span>
                      <span className="text-slate-300">
                        {isIt ? 'Totale:' : 'Total:'} <strong>{selectedBatchModelKeys.length}</strong>
                      </span>
                      {selectedBatchModelKeys.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setSelectedBatchModelKeys([])}
                          className="text-slate-400 hover:text-rose-300 underline cursor-pointer"
                        >
                          {isIt ? 'Svuota' : 'Clear'}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    {/* PART 1: MODELLI LOCALI (OLLAMA SLM) */}
                    <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-3.5 flex flex-col gap-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800">
                        <div>
                          <div className="text-xs font-mono uppercase font-semibold text-cyan-400">
                            {isIt ? 'Modelli Locali (SLM · Ollama)' : 'Local Models (SLM · Ollama)'}
                          </div>
                          <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                            <span className={serverConfig.isConnected ? 'text-emerald-400' : 'text-amber-400'}>
                              {serverConfig.isConnected
                                ? isIt
                                  ? `Ollama Live · ${serverConfig.availableModels.length} installati`
                                  : `Ollama Live · ${serverConfig.availableModels.length} installed`
                                : isIt
                                  ? `Ollama Offline (${serverConfig.host})`
                                  : `Ollama Offline (${serverConfig.host})`}
                            </span>
                            {' · '}
                            <span>
                              {selectedLocalCount} {isIt ? 'selezionati' : 'selected'}
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {onRefreshConnection && (
                            <button
                              type="button"
                              onClick={onRefreshConnection}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 bg-slate-900 hover:border-cyan-400/60 text-[11px] font-mono text-slate-200 cursor-pointer"
                            >
                              <RefreshCw className="w-3 h-3 text-cyan-400" />
                              {isIt ? 'Rileva' : 'Detect'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={selectLiveLocalModels}
                            className="px-2 py-1 rounded border border-slate-700 bg-slate-900 hover:border-cyan-400/60 text-[11px] font-mono text-slate-200 cursor-pointer"
                          >
                            {serverConfig.isConnected && serverConfig.availableModels.length > 0
                              ? isIt
                                ? 'Seleziona Live'
                                : 'Select Live'
                              : isIt
                                ? 'Seleziona 3'
                                : 'Select 3'}
                          </button>
                          <button
                            type="button"
                            onClick={clearLocalModels}
                            disabled={selectedLocalCount === 0}
                            className="px-2 py-1 rounded border border-slate-800 bg-slate-900/70 hover:border-slate-600 text-[11px] font-mono text-slate-400 hover:text-slate-200 cursor-pointer disabled:opacity-40"
                          >
                            {isIt ? 'Nessuno' : 'None'}
                          </button>
                        </div>
                      </div>

                      {/* Filter + Add custom Ollama tag */}
                      <div className="flex flex-col sm:flex-row gap-1.5">
                        <input
                          type="text"
                          value={localListFilter}
                          onChange={(e) => setLocalListFilter(e.target.value)}
                          placeholder={isIt ? 'Filtra elenco modelli locali...' : 'Filter local models...'}
                          className="flex-1 bg-slate-900 border border-slate-700 rounded-md px-2.5 py-1.5 text-[11px] font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
                        />
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            value={newLocalTagInput}
                            onChange={(e) => setNewLocalTagInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleAddCustomLocalTag();
                              }
                            }}
                            placeholder={isIt ? 'Tag custom (es. gemma3:4b)' : 'Custom tag (e.g. gemma3:4b)'}
                            className="w-40 bg-slate-900 border border-slate-700 rounded-md px-2 py-1.5 text-[11px] font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
                          />
                          <button
                            type="button"
                            onClick={handleAddCustomLocalTag}
                            disabled={!newLocalTagInput.trim()}
                            className="px-2 py-1.5 rounded-md border border-cyan-500/50 bg-cyan-950/40 hover:bg-cyan-900/50 text-[11px] font-mono font-semibold text-cyan-300 cursor-pointer disabled:opacity-40 shrink-0"
                          >
                            + SLM
                          </button>
                        </div>
                      </div>

                      {/* Scrollable Local Model Checklist */}
                      <div className="max-h-60 overflow-y-auto border border-slate-800 rounded-lg divide-y divide-slate-800/70 bg-slate-950">
                        {filteredLocalOllama.map((mt) => {
                          const checked = selectedBatchModelKeys.includes(mt.key);
                          const isInstalled =
                            serverConfig.isConnected && serverConfig.availableModels.includes(mt.model);
                          const isCustom = customLocalTags.includes(mt.model);
                          return (
                            <label
                              key={mt.key}
                              className={`flex items-center justify-between gap-2 px-3 py-2 text-xs cursor-pointer transition-colors ${
                                checked
                                  ? 'bg-cyan-950/35 text-slate-100'
                                  : 'text-slate-300 hover:bg-slate-900/80'
                              }`}
                            >
                              <span className="flex items-center gap-2.5 min-w-0">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(e) => toggleModelKey(mt.key, e.target.checked)}
                                  className="accent-cyan-400 shrink-0"
                                />
                                <span className="font-mono truncate">{mt.model}</span>
                              </span>
                              <span
                                className={`text-[10px] font-mono shrink-0 ${
                                  isInstalled
                                    ? 'text-emerald-400 font-semibold'
                                    : isCustom
                                      ? 'text-cyan-300'
                                      : 'text-slate-500'
                                }`}
                              >
                                {isInstalled ? 'Ollama Live' : isCustom ? 'Custom' : 'Preset Ollama'}
                              </span>
                            </label>
                          );
                        })}

                        {filteredLocalDry.length > 0 && (
                          <>
                            <div className="px-3 py-1 bg-slate-900/80 text-[10px] font-mono uppercase text-slate-500">
                              {isIt ? 'Simulatore SLM Dry-Run (Offline)' : 'SLM Dry-Run Simulator (Offline)'}
                            </div>
                            {filteredLocalDry.map((mt) => {
                              const checked = selectedBatchModelKeys.includes(mt.key);
                              return (
                                <label
                                  key={mt.key}
                                  className={`flex items-center justify-between gap-2 px-3 py-2 text-xs cursor-pointer transition-colors ${
                                    checked
                                      ? 'bg-amber-950/25 text-slate-100'
                                      : 'text-slate-400 hover:bg-slate-900/80'
                                  }`}
                                >
                                  <span className="flex items-center gap-2.5 min-w-0">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={(e) => toggleModelKey(mt.key, e.target.checked)}
                                      className="accent-amber-400 shrink-0"
                                    />
                                    <span className="font-mono truncate">{mt.model}</span>
                                  </span>
                                  <span className="text-[10px] font-mono shrink-0 text-amber-400/80">
                                    Dry-Run offline
                                  </span>
                                </label>
                              );
                            })}
                          </>
                        )}

                        {filteredLocalOllama.length === 0 && filteredLocalDry.length === 0 && (
                          <div className="px-3 py-6 text-center text-xs font-mono text-slate-500">
                            {isIt ? 'Nessun modello locale trovato.' : 'No local models match filter.'}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* PART 2: MODELLI CLOUD */}
                    <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-3.5 flex flex-col gap-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800">
                        <div>
                          <div className="text-xs font-mono uppercase font-semibold text-emerald-400">
                            {isIt ? 'Modelli Cloud (API Server-Side)' : 'Cloud Models (Server-Side API)'}
                          </div>
                          <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                            <span className={cloudModelTargets.length > 0 ? 'text-emerald-400' : 'text-amber-400'}>
                              {cloudModelTargets.length > 0
                                ? isIt
                                  ? `${configuredCloud.length} provider attivi · ${cloudModelTargets.length} modelli`
                                  : `${configuredCloud.length} active providers · ${cloudModelTargets.length} models`
                                : isIt
                                  ? 'Nessuna API key Cloud attiva (solo Dry-Run)'
                                  : 'No Cloud API key configured (Dry-Run only)'}
                            </span>
                            {' · '}
                            <span>
                              {selectedCloudCount} {isIt ? 'selezionati' : 'selected'}
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={selectAllCloudModels}
                            className="px-2 py-1 rounded border border-slate-700 bg-slate-900 hover:border-emerald-400/60 text-[11px] font-mono text-slate-200 cursor-pointer"
                          >
                            {isIt ? 'Seleziona Tutti' : 'Select All'}
                          </button>
                          <button
                            type="button"
                            onClick={clearCloudModels}
                            disabled={selectedCloudCount === 0}
                            className="px-2 py-1 rounded border border-slate-800 bg-slate-900/70 hover:border-slate-600 text-[11px] font-mono text-slate-400 hover:text-slate-200 cursor-pointer disabled:opacity-40"
                          >
                            {isIt ? 'Nessuno' : 'None'}
                          </button>
                        </div>
                      </div>

                      {/* Filter + Add custom OpenRouter/Groq/Gemini model */}
                      <div className="flex flex-col sm:flex-row gap-1.5">
                        <input
                          type="text"
                          value={cloudListFilter}
                          onChange={(e) => setCloudListFilter(e.target.value)}
                          placeholder={
                            isIt
                              ? 'Filtra cloud (openrouter, groq, gemini...)'
                              : 'Filter cloud (openrouter, groq, gemini...)'
                          }
                          className="flex-1 bg-slate-900 border border-slate-700 rounded-md px-2.5 py-1.5 text-[11px] font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
                        />
                        <div className="flex items-center gap-1">
                          <select
                            value={newCloudProvider}
                            onChange={(e) => setNewCloudProvider(e.target.value)}
                            className="bg-slate-900 border border-slate-700 rounded-md px-1.5 py-1.5 text-[11px] font-mono text-slate-200 focus:outline-none focus:border-emerald-500"
                          >
                            <option value="openrouter">openrouter</option>
                            <option value="groq">groq</option>
                            <option value="nvidia">nvidia</option>
                            <option value="gemini">gemini</option>
                          </select>
                          <input
                            type="text"
                            value={newCloudModelInput}
                            onChange={(e) => setNewCloudModelInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleAddCustomCloudModel();
                              }
                            }}
                            placeholder={isIt ? 'ID modello cloud...' : 'Cloud model ID...'}
                            className="w-32 bg-slate-900 border border-slate-700 rounded-md px-2 py-1.5 text-[11px] font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
                          />
                          <button
                            type="button"
                            onClick={handleAddCustomCloudModel}
                            disabled={!newCloudModelInput.trim()}
                            className="px-2 py-1.5 rounded-md border border-emerald-500/50 bg-emerald-950/40 hover:bg-emerald-900/50 text-[11px] font-mono font-semibold text-emerald-300 cursor-pointer disabled:opacity-40 shrink-0"
                          >
                            + Cloud
                          </button>
                        </div>
                      </div>

                      {/* Scrollable Cloud Model Checklist */}
                      <div className="max-h-60 overflow-y-auto border border-slate-800 rounded-lg divide-y divide-slate-800/70 bg-slate-950">
                        {filteredCloudLive.map((mt) => {
                          const checked = selectedBatchModelKeys.includes(mt.key);
                          const missingKey = mt.label.includes('chiave mancante');
                          return (
                            <label
                              key={mt.key}
                              className={`flex items-center justify-between gap-2 px-3 py-2 text-xs cursor-pointer transition-colors ${
                                checked
                                  ? 'bg-emerald-950/35 text-slate-100'
                                  : missingKey
                                    ? 'text-slate-500 hover:bg-slate-900/60'
                                    : 'text-slate-300 hover:bg-slate-900/80'
                              }`}
                            >
                              <span className="flex items-center gap-2.5 min-w-0">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(e) => toggleModelKey(mt.key, e.target.checked)}
                                  className="accent-emerald-500 shrink-0"
                                />
                                <span className="font-mono truncate">{mt.model}</span>
                              </span>
                              <span
                                className={`text-[10px] font-mono shrink-0 ${
                                  missingKey ? 'text-amber-400/80' : 'text-emerald-400'
                                }`}
                              >
                                {missingKey ? `${mt.cloudProvider} · No Key` : mt.cloudProvider}
                              </span>
                            </label>
                          );
                        })}

                        {filteredCloudDry.length > 0 && (
                          <>
                            <div className="px-3 py-1 bg-slate-900/80 text-[10px] font-mono uppercase text-slate-500">
                              {isIt ? 'Simulatore Cloud Dry-Run (Offline)' : 'Cloud Dry-Run Simulator (Offline)'}
                            </div>
                            {filteredCloudDry.map((mt) => {
                              const checked = selectedBatchModelKeys.includes(mt.key);
                              return (
                                <label
                                  key={mt.key}
                                  className={`flex items-center justify-between gap-2 px-3 py-2 text-xs cursor-pointer transition-colors ${
                                    checked
                                      ? 'bg-amber-950/25 text-slate-100'
                                      : 'text-slate-400 hover:bg-slate-900/80'
                                  }`}
                                >
                                  <span className="flex items-center gap-2.5 min-w-0">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={(e) => toggleModelKey(mt.key, e.target.checked)}
                                      className="accent-amber-400 shrink-0"
                                    />
                                    <span className="font-mono truncate">{mt.model}</span>
                                  </span>
                                  <span className="text-[10px] font-mono shrink-0 text-amber-400/80">
                                    Dry-Run offline
                                  </span>
                                </label>
                              );
                            })}
                          </>
                        )}

                        {filteredCloudLive.length === 0 && filteredCloudDry.length === 0 && (
                          <div className="px-3 py-6 text-center text-xs font-mono text-slate-500">
                            {isIt ? 'Nessun modello cloud trovato.' : 'No cloud models match filter.'}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* Row 2: Strategy Matrix + Subset + Run */}
            <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4 pt-3 border-t border-slate-800">
              <div className="space-y-2 flex-1">
                <div className="text-[11px] font-mono uppercase text-slate-400">
                  {isIt
                    ? '2. Seleziona Strategie (C0 Senza NCAS vs Track A LLM Tools vs Track B Python)'
                    : '2. Select Strategies (C0 No NCAS vs Track A LLM Tools vs Track B Python)'}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {overview.strategies.map((s) => {
                    const checked = batchStrategies.includes(s.id);
                    const activeCls =
                      s.track === 'C0'
                        ? 'bg-rose-950/30 border-rose-500/50 text-slate-100'
                        : s.track === 'A'
                          ? 'bg-cyan-950/30 border-cyan-500/50 text-slate-100'
                          : 'bg-amber-950/25 border-amber-500/50 text-slate-100';
                    return (
                      <label
                        key={s.id}
                        className={`flex items-start gap-2 p-2.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                          checked ? activeCls : 'bg-slate-950/70 border-slate-800 text-slate-400'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) setBatchStrategies((prev) => [...prev, s.id]);
                            else setBatchStrategies((prev) => prev.filter((id) => id !== s.id));
                          }}
                          className="mt-0.5 accent-emerald-500"
                        />
                        <div className="min-w-0">
                          <div className="font-mono font-semibold truncate">{s.shortLabel}</div>
                          <div className="text-[10px] text-slate-400">{s.llmSteps}</div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="w-full lg:w-64 space-y-3 shrink-0">
                <div>
                  <label className="block text-[11px] font-mono uppercase text-slate-400 mb-1">
                    {isIt ? '3. Sottoinsieme Query' : '3. Query Subset'}
                  </label>
                  <select
                    value={batchSubset}
                    onChange={(e) => setBatchSubset(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-xs font-mono text-slate-100"
                  >
                    <option value="4">4 task (1 per ramo · smoke)</option>
                    <option value="8">8 task (2 per ramo · rapido)</option>
                    <option value="16">16 task (4 per ramo)</option>
                    <option value="40">40 task (10 per ramo)</option>
                    <option value="tiered_12">
                      {isIt ? '12 task a livelli (4 L1 + 4 L2 + 4 L3)' : '12 tiered tasks (4 L1 + 4 L2 + 4 L3)'}
                    </option>
                    <option value="tiered_24">
                      {isIt ? '24 task a livelli (8 L1 + 8 L2 + 8 L3)' : '24 tiered tasks (8 L1 + 8 L2 + 8 L3)'}
                    </option>
                    <option value="L1_easy">
                      {isIt
                        ? `Solo L1 Facile (${suiteDetail?.difficultyCounts?.L1_easy ?? (suiteDetail?.tasks.filter((t) => t.difficulty === 'L1_easy').length || 0)} task)`
                        : `L1 Easy only (${suiteDetail?.difficultyCounts?.L1_easy ?? (suiteDetail?.tasks.filter((t) => t.difficulty === 'L1_easy').length || 0)} tasks)`}
                    </option>
                    <option value="L2_medium">
                      {isIt
                        ? `Solo L2 Medio (${suiteDetail?.difficultyCounts?.L2_medium ?? (suiteDetail?.tasks.filter((t) => t.difficulty === 'L2_medium').length || 0)} task)`
                        : `L2 Medium only (${suiteDetail?.difficultyCounts?.L2_medium ?? (suiteDetail?.tasks.filter((t) => t.difficulty === 'L2_medium').length || 0)} tasks)`}
                    </option>
                    <option value="L3_hard">
                      {isIt
                        ? `Solo L3 Difficile (${suiteDetail?.difficultyCounts?.L3_hard ?? (suiteDetail?.tasks.filter((t) => t.difficulty === 'L3_hard').length || 0)} task)`
                        : `L3 Hard only (${suiteDetail?.difficultyCounts?.L3_hard ?? (suiteDetail?.tasks.filter((t) => t.difficulty === 'L3_hard').length || 0)} tasks)`}
                    </option>
                    {selectedSuiteId === 'insurance_161' && (
                      <>
                        <option value="dev">Split dev (81 task · base)</option>
                        <option value="held-out">Split held-out (80 task · perturbata)</option>
                      </>
                    )}
                    <option value="all">
                      {isIt
                        ? `Intera batteria (${suiteDetail?.tasks.length || 0} task)`
                        : `Full suite (${suiteDetail?.tasks.length || 0} tasks)`}
                    </option>
                  </select>
                </div>

                <label className="flex items-start gap-2 text-[11px] font-mono text-slate-300 cursor-pointer select-none bg-slate-950/70 border border-slate-800 rounded-lg px-2.5 py-2">
                  <input
                    type="checkbox"
                    checked={noThinkOllama}
                    onChange={(e) => setNoThinkOllama(e.target.checked)}
                    className="mt-0.5 accent-emerald-500 shrink-0"
                  />
                  <span>
                    {isIt
                      ? 'Disabilita blocchi <think> sui modelli reasoning (think: false; se deselezionato usa budget esteso 1024–2048 tok / timeout 150s)'
                      : 'Disable <think> reasoning blocks on Ollama (think: false; unchecked uses expanded 1024–2048 tok budget / 150s timeout)'}
                  </span>
                </label>

                <div className="flex gap-2">
                  {!batchRunning ? (
                    <button
                      type="button"
                      disabled={batchStrategies.length === 0 || selectedBatchModelKeys.length === 0 || !suiteDetail}
                      onClick={() => void handleRunBatch()}
                      className="flex-1 flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      <Play className="w-3.5 h-3.5" />
                      {isIt ? 'Avvia Campagna' : 'Run Campaign'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleAbortBatch}
                      className="flex-1 flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-rose-500 hover:bg-rose-400 text-slate-950 text-xs font-bold cursor-pointer"
                    >
                      <Square className="w-3.5 h-3.5" />
                      {isIt ? 'Interrompi' : 'Abort'}
                    </button>
                  )}
                </div>
              </div>
            </div>

            {(batchRunning || batchProgress.total > 0 || batchLogs.length > 0) && (
              <div className="pt-2 border-t border-slate-800">
                <ExecutionTerminal
                  title={`casualwatt-ncas ~ campagna ${selectedSuiteId} live stream`}
                  logs={batchLogs}
                  isRunning={batchRunning}
                  progress={{
                    done: batchProgress.done,
                    total: batchProgress.total,
                    label:
                      (batchProgress.currentLabel || (isIt ? 'Completato' : 'Completed')) +
                      (batchProgress.lastMs != null && batchProgress.done > 0
                        ? ` · ultima ${(batchProgress.lastMs / 1000).toFixed(1)}s`
                        : ''),
                    passed: batchProgress.passed,
                    failed: batchProgress.failed
                  }}
                  onClear={() => setBatchLogs([])}
                  maxHeight="max-h-64"
                />
              </div>
            )}

            {batchError && (
              <div className="p-3 rounded-lg bg-rose-950/40 border border-rose-500/40 text-xs text-rose-200 font-mono">
                {batchError}
              </div>
            )}
          </div>

          {/* High-Level Thesis Impact KPIs (NCAS vs C0 & SLM vs Cloud) */}
          {campaignImpactSummary && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 font-mono tabular-nums">
              <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-4">
                <div className="text-[10px] uppercase text-slate-400">
                  {isIt ? 'Migliore Con NCAS vs Senza (C0)' : 'Best With NCAS vs Direct (C0)'}
                </div>
                <div className="text-lg font-bold text-emerald-400 mt-1">
                  {campaignImpactSummary.bestMudilab
                    ? `${(campaignImpactSummary.bestMudilab.accuracy * 100).toFixed(1)}%`
                    : '—'}
                  {campaignImpactSummary.bestC0 && (
                    <span className="text-slate-400 text-xs font-normal ml-2">
                      vs {(campaignImpactSummary.bestC0.accuracy * 100).toFixed(1)}% (C0)
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5 truncate">
                  {campaignImpactSummary.bestMudilab
                    ? `${campaignImpactSummary.bestMudilab.model} · ${campaignImpactSummary.bestMudilab.strategyId}`
                    : '—'}
                </div>
              </div>

              <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-4">
                <div className="text-[10px] uppercase text-slate-400">
                  {isIt ? 'Impatto Energetico ECPC (J/corretta)' : 'Energy Impact ECPC (J/correct)'}
                </div>
                <div className="text-lg font-bold text-amber-300 mt-1">
                  {campaignImpactSummary.bestMudilab?.ecpcJ != null
                    ? `${campaignImpactSummary.bestMudilab.ecpcJ.toFixed(1)} J/c`
                    : '—'}
                  {campaignImpactSummary.bestMudilab?.deltaEcpcPctVsC0 != null && (
                    <span
                      className={`text-xs ml-2 ${
                        campaignImpactSummary.bestMudilab.deltaEcpcPctVsC0 <= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      ({campaignImpactSummary.bestMudilab.deltaEcpcPctVsC0 >= 0 ? '+' : ''}
                      {campaignImpactSummary.bestMudilab.deltaEcpcPctVsC0.toFixed(0)}% vs C0)
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  {campaignImpactSummary.bestC0?.ecpcJ != null
                    ? `Baseline C0: ${campaignImpactSummary.bestC0.ecpcJ.toFixed(1)} J/c`
                    : isIt
                      ? 'Includi C0 per calcolare ΔECPC'
                      : 'Include C0 to compute ΔECPC'}
                </div>
              </div>

              <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-4">
                <div className="text-[10px] uppercase text-slate-400">
                  {isIt ? 'SLM Locale + NCAS vs Cloud Diretto' : 'Local SLM + NCAS vs Cloud Direct'}
                </div>
                <div className="text-lg font-bold text-cyan-300 mt-1">
                  {campaignImpactSummary.bestSlmMudilab
                    ? `${(campaignImpactSummary.bestSlmMudilab.accuracy * 100).toFixed(1)}%`
                    : '—'}
                  {campaignImpactSummary.bestCloudDirect && (
                    <span className="text-slate-400 text-xs font-normal ml-2">
                      vs {(campaignImpactSummary.bestCloudDirect.accuracy * 100).toFixed(1)}% Cloud C0
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5 truncate">
                  {campaignImpactSummary.bestSlmMudilab
                    ? `${campaignImpactSummary.bestSlmMudilab.model} (${campaignImpactSummary.bestSlmMudilab.ecpcJ?.toFixed(1) ?? '∞'} J/c)`
                    : isIt
                      ? 'Seleziona SLM Locale + Cloud'
                      : 'Select Local SLM + Cloud'}
                </div>
              </div>
            </div>
          )}

          {/* Results Summary Table */}
          {batchAggregates.length > 0 && (
            <>
              <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-white">
                      {isIt
                        ? 'Tabella Comparativa Modelli × Strategie (Wilson 95% CI, Δ vs C0 & ECPC)'
                        : 'Models × Strategies Comparison Table (Wilson 95% CI, Δ vs C0 & ECPC)'}
                    </h3>
                    <p className="text-[11px] text-slate-400 font-mono">
                      suite={selectedSuiteId} · groups={batchAggregates.length} · runs={batchRuns.length}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleSaveBatchToResults()}
                      className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25 text-xs font-semibold cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" />
                      {isIt ? 'Salva in Results' : 'Save to Results'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        triggerFileDownload(
                          `mudilab_${selectedSuiteId}_runs.csv`,
                          buildMudilabCsv(batchRuns),
                          'text/csv;charset=utf-8'
                        )
                      }
                      className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-950 text-slate-200 hover:border-slate-500 text-xs font-mono cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" /> CSV
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        triggerFileDownload(
                          `mudilab_${selectedSuiteId}_table.tex`,
                          buildMudilabLatexTable(
                            batchAggregates,
                            suiteDetail?.title || selectedSuiteId,
                            Array.from(new Set(batchAggregates.map((a) => a.model))).join(', ')
                          )
                        )
                      }
                      className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-950 text-slate-200 hover:border-slate-500 text-xs font-mono cursor-pointer"
                    >
                      <FileCode2 className="w-3.5 h-3.5" /> LaTeX
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        triggerFileDownload(
                          `mudilab_${selectedSuiteId}_bundle.json`,
                          JSON.stringify({ aggregates: batchAggregates, runs: batchRuns }, null, 2),
                          'application/json'
                        )
                      }
                      className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-950 text-slate-200 hover:border-slate-500 text-xs font-mono cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" /> JSON
                    </button>
                  </div>
                </div>

                {saveMessage && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-emerald-400 bg-emerald-500/10 border border-emerald-500/25 rounded-lg px-3 py-1.5">
                    <span>{saveMessage}</span>
                    {onOpenResultsViewer && (
                      <button
                        type="button"
                        onClick={onOpenResultsViewer}
                        className="underline text-emerald-300 hover:text-white cursor-pointer"
                      >
                        {isIt ? 'Apri Results Viewer' : 'Open Results Viewer'}
                      </button>
                    )}
                  </div>
                )}

                <div className="overflow-x-auto border border-slate-800 rounded-lg">
                  <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
                    <thead>
                      <tr className="bg-slate-950 border-b border-slate-800 text-slate-400 uppercase text-[10px]">
                        <th className="px-3 py-2">Modello</th>
                        <th className="px-3 py-2">Tier</th>
                        <th className="px-3 py-2">Strategia</th>
                        <th className="px-3 py-2">OK / n</th>
                        <th className="px-3 py-2">Accuracy [95% CI]</th>
                        <th className="px-3 py-2">Label / Map</th>
                        <th className="px-3 py-2">Tool Att./OK</th>
                        <th className="px-3 py-2">Δ Acc vs C0</th>
                        <th className="px-3 py-2">Valid Energy</th>
                        <th className="px-3 py-2">ECPC VALID</th>
                        <th className="px-3 py-2">Mean J (All)</th>
                        <th className="px-3 py-2">ECPC All (est.)</th>
                        <th className="px-3 py-2">Δ ECPC vs C0</th>
                        <th className="px-3 py-2">Pareto</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {batchAggregates.map((a) => (
                        <tr key={a.groupKey} className="hover:bg-slate-950/60">
                          <td className="px-3 py-2 font-semibold text-slate-100 whitespace-nowrap">{a.model}</td>
                          <td className="px-3 py-2 text-slate-400 whitespace-nowrap">
                            {a.tier === 'cloud' ? 'Cloud' : 'SLM'} · {a.energyDomain}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <span
                              className={
                                a.track === 'C0'
                                  ? 'text-rose-400 font-bold'
                                  : a.track === 'A'
                                    ? 'text-cyan-400 font-bold'
                                    : 'text-amber-400 font-bold'
                              }
                            >
                              {a.strategyId}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-slate-200">
                            {a.correct}/{a.scoredCount ?? a.n}
                            {(a.failedBeforeInferenceCount ?? 0) > 0 && (
                              <span className="text-[10px] text-rose-400 block">
                                err op: {a.failedBeforeInferenceCount}/{a.n}
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-slate-100 whitespace-nowrap">
                            {a.accuracyScored !== null && a.accuracyScored !== undefined ? (
                              <>
                                {(a.accuracyScored * 100).toFixed(1)}%{' '}
                                <span className="text-slate-500">
                                  {a.ci95 ? `[${(a.ci95[0] * 100).toFixed(1)}–${(a.ci95[1] * 100).toFixed(1)}]` : 'N/A'}
                                </span>
                              </>
                            ) : (
                              <span className="text-slate-500">— (Non valutabile)</span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-slate-300 whitespace-nowrap">
                            {a.labelAccuracy != null ? `${(a.labelAccuracy * 100).toFixed(0)}%` : 'N/A'} /{' '}
                            {a.mappingAccuracy != null ? `${(a.mappingAccuracy * 100).toFixed(0)}%` : 'N/A'}
                          </td>
                          <td className="px-3 py-2 text-slate-300 whitespace-nowrap">
                            {(a.toolAttemptRate * 100).toFixed(0)}% / {(a.toolSuccessRate * 100).toFixed(0)}%
                            {a.jsonEmulatedToolInvokeRate > 0 && (
                              <span className="ml-1 text-[10px] text-amber-400" title="JSON-emulated fallback used">
                                (emul {(a.jsonEmulatedToolInvokeRate * 100).toFixed(0)}%)
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {a.deltaAccVsC0 != null ? (
                              <span className={a.deltaAccVsC0 >= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400'}>
                                {a.deltaAccVsC0 >= 0 ? '+' : ''}
                                {(a.deltaAccVsC0 * 100).toFixed(1)} pp
                              </span>
                            ) : (
                              <span className="text-slate-600">—</span>
                            )}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <span
                              className={
                                a.validEnergyCoverage === 1
                                  ? 'text-emerald-400 font-semibold'
                                  : a.validEnergyCount > 0
                                    ? 'text-amber-300'
                                    : 'text-slate-500'
                              }
                            >
                              {a.validEnergyCount}/{a.n} ({(a.validEnergyCoverage * 100).toFixed(0)}%)
                            </span>
                          </td>
                          <td className="px-3 py-2 font-bold text-emerald-300 whitespace-nowrap">
                            {a.validEcpcJ != null ? `${a.validEcpcJ.toFixed(1)} J/c` : '—'}
                          </td>
                          <td className="px-3 py-2 text-slate-300">
                            {a.allRunsMeanEnergyJ != null ? a.allRunsMeanEnergyJ.toFixed(1) : '—'}
                          </td>
                          <td className="px-3 py-2 font-bold text-amber-300">
                            {a.allRunsEcpcJ != null ? a.allRunsEcpcJ.toFixed(1) : '—'}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {a.deltaEcpcPctVsC0 != null ? (
                              <span className={a.deltaEcpcPctVsC0 <= 0 ? 'text-emerald-400 font-bold' : 'text-rose-400'}>
                                {a.deltaEcpcPctVsC0 >= 0 ? '+' : ''}
                                {a.deltaEcpcPctVsC0.toFixed(0)}%
                              </span>
                            ) : (
                              <span className="text-slate-600">—</span>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            {a.isOnPareto ? (
                              <span className="text-emerald-400 font-bold">OPTIMAL</span>
                            ) : (
                              <span className="text-slate-600">—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Pareto Chart + Paired McNemar Side-by-Side */}
              <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
                <div className="xl:col-span-2">
                  <MudilabParetoChart
                    aggregates={batchAggregates}
                    historicalRef={selectedSuiteId === 'insurance_161' ? overview.historical321Audit : null}
                    lang={lang}
                  />
                </div>

                <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-4 space-y-3">
                  <div>
                    <h4 className="text-sm font-semibold text-white">
                      {isIt ? 'Test Accoppiato di McNemar Esatto' : 'Exact Paired McNemar Test'}
                    </h4>
                    <p className="text-[11px] text-slate-400">
                      {isIt
                        ? 'Confronta due coppie (Modello × Strategia) sugli stessi task ID.'
                        : 'Compare any two (Model × Strategy) groups on paired task IDs.'}
                    </p>
                  </div>

                  <div className="space-y-2">
                    <select
                      value={mcNemarKeyX}
                      onChange={(e) => setMcNemarKeyX(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-[11px] font-mono text-cyan-300"
                    >
                      {batchAggregates.map((a) => (
                        <option key={a.groupKey} value={a.groupKey}>
                          X: {a.model} · {a.strategyId}
                        </option>
                      ))}
                    </select>
                    <select
                      value={mcNemarKeyY}
                      onChange={(e) => setMcNemarKeyY(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-[11px] font-mono text-amber-300"
                    >
                      {batchAggregates.map((a) => (
                        <option key={a.groupKey} value={a.groupKey}>
                          Y: {a.model} · {a.strategyId}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs font-mono tabular-nums">
                    <div className="bg-slate-950 border border-slate-800 rounded-lg p-2.5">
                      <div className="text-[10px] text-slate-500">Both OK</div>
                      <div className="text-base font-bold text-emerald-400">{mcNemarResult.bothCorrect}</div>
                    </div>
                    <div className="bg-slate-950 border border-slate-800 rounded-lg p-2.5">
                      <div className="text-[10px] text-slate-500">Both Wrong</div>
                      <div className="text-base font-bold text-slate-400">{mcNemarResult.bothWrong}</div>
                    </div>
                    <div className="bg-slate-950 border border-slate-800 rounded-lg p-2.5">
                      <div className="text-[10px] text-slate-500">Only X OK</div>
                      <div className="text-base font-bold text-cyan-400">{mcNemarResult.aOnly}</div>
                    </div>
                    <div className="bg-slate-950 border border-slate-800 rounded-lg p-2.5">
                      <div className="text-[10px] text-slate-500">Only Y OK</div>
                      <div className="text-base font-bold text-amber-400">{mcNemarResult.bOnly}</div>
                    </div>
                  </div>

                  <div className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2.5 flex items-center justify-between text-xs font-mono">
                    <span className="text-slate-400">n={mcNemarResult.nPaired} · exact p-value</span>
                    <span
                      className={`font-bold ${
                        mcNemarResult.exactPValue != null && mcNemarResult.exactPValue < 0.05
                          ? 'text-emerald-400'
                          : 'text-slate-200'
                      }`}
                    >
                      {mcNemarResult.exactPValue != null ? mcNemarResult.exactPValue.toFixed(4) : '—'}
                    </span>
                  </div>
                </div>
              </div>

              {batchDifficultyRows.rows.length > 0 && (
                <div className="bg-slate-900/75 border border-slate-800 rounded-xl overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-800">
                    <h4 className="text-sm font-semibold text-white">
                      {isIt
                        ? 'Accuratezza per Livello di Difficoltà (L1 Facile → L2 Medio → L3 Difficile)'
                        : 'Accuracy by Difficulty Tier (L1 Easy → L2 Medium → L3 Hard)'}
                    </h4>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs font-mono tabular-nums text-left">
                      <thead className="bg-slate-950/70 text-[10px] uppercase text-slate-400">
                        <tr>
                          <th className="px-3 py-2">{isIt ? 'Modello · Strategia' : 'Model · Strategy'}</th>
                          <th className="px-3 py-2">{DIFFICULTY_LABELS.L1_easy[lang]}</th>
                          <th className="px-3 py-2">{DIFFICULTY_LABELS.L2_medium[lang]}</th>
                          <th className="px-3 py-2">{DIFFICULTY_LABELS.L3_hard[lang]}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {batchDifficultyRows.rows.map((row) => (
                          <tr key={row.groupKey}>
                            <td className="px-3 py-2 text-slate-200 whitespace-nowrap">
                              {row.model} · <span className="text-slate-400">{row.strategyId}</span>
                            </td>
                            {batchDifficultyRows.tiers.map((tier) => {
                              const cell = row.byTier[tier];
                              if (cell.n === 0) {
                                return (
                                  <td key={tier} className="px-3 py-2 text-slate-600">
                                    —
                                  </td>
                                );
                              }
                              const pct = (cell.correct / cell.n) * 100;
                              return (
                                <td key={tier} className="px-3 py-2 whitespace-nowrap text-slate-200">
                                  <span className={pct >= 70 ? 'text-emerald-400 font-semibold' : pct >= 40 ? 'text-amber-300' : 'text-rose-300'}>
                                    {pct.toFixed(1)}%
                                  </span>{' '}
                                  <span className="text-slate-500">({cell.correct}/{cell.n})</span>
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Per-Run Evaluator Verification Table */}
              <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-white">
                      {isIt
                        ? 'Ispezione Risposte & Audit Valutatore (Verifica riga per riga)'
                        : 'Per-Run Response Inspector & Evaluator Audit'}
                    </h3>
                    <p className="text-[11px] text-slate-400">
                      {isIt
                        ? 'Clicca una riga per verificare la risposta grezza del modello rispetto alla ground truth certificata e al valore estratto da CasualWatt.'
                        : 'Click any row to inspect the raw model response against certified ground truth and CasualWatt parsed value.'}
                    </p>
                  </div>
                  <div className="flex items-center gap-1 bg-slate-950 border border-slate-800 rounded-lg p-1 text-xs font-mono">
                    {(['all', 'wrong', 'correct'] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setRunAuditFilter(f)}
                        className={`px-2.5 py-1 rounded-md cursor-pointer ${
                          runAuditFilter === f ? 'bg-slate-800 text-white font-bold' : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {f === 'all'
                          ? `${isIt ? 'Tutti' : 'All'} (${batchRuns.length})`
                          : f === 'wrong'
                            ? `${isIt ? 'Errori' : 'Wrong'} (${batchRuns.filter((r) => r.verdict && !r.verdict.overallCorrect).length})`
                            : `${isIt ? 'Corrette' : 'Correct'} (${batchRuns.filter((r) => r.verdict?.overallCorrect).length})`}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="max-h-[380px] overflow-y-auto border border-slate-800 rounded-lg">
                  <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
                    <thead className="sticky top-0 bg-slate-950 border-b border-slate-800 text-[10px] uppercase text-slate-400">
                      <tr>
                        <th className="px-3 py-2">Task</th>
                        <th className="px-3 py-2">Modello · Strategia</th>
                        <th className="px-3 py-2">GT Attesa</th>
                        <th className="px-3 py-2">Estratto</th>
                        <th className="px-3 py-2">Diff</th>
                        <th className="px-3 py-2">Energia</th>
                        <th className="px-3 py-2">Verdetto</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {filteredBatchRuns.map((r) => {
                        const expanded = inspectedRunId === r.runId;
                        return (
                          <React.Fragment key={r.runId}>
                            <tr
                              onClick={() => setInspectedRunId(expanded ? null : r.runId)}
                              className="cursor-pointer hover:bg-slate-950/70"
                            >
                              <td className="px-3 py-2 text-slate-200 whitespace-nowrap">
                                {r.taskId} · {r.ramo}
                              </td>
                              <td className="px-3 py-2 text-slate-300 whitespace-nowrap">
                                {r.model} · {r.strategyId}
                              </td>
                              <td className="px-3 py-2 text-slate-300 whitespace-nowrap">
                                {r.verdict?.expectedSummary || '—'}
                              </td>
                              <td className="px-3 py-2 text-slate-200 whitespace-nowrap">
                                {formatExtracted(r.verdict)}
                              </td>
                              <td className="px-3 py-2 text-slate-400 whitespace-nowrap">
                                {r.verdict?.absError != null ? r.verdict.absError.toExponential(1) : '—'}
                              </td>
                              <td className="px-3 py-2 text-slate-300 whitespace-nowrap">
                                {r.energy.grossJ != null ? `${r.energy.grossJ.toFixed(1)} J` : 'Non disponibile'}
                              </td>
                              <td className="px-3 py-2 whitespace-nowrap font-bold">
                                <span
                                  className={
                                    r.executionStatus === 'FAILED_BEFORE_INFERENCE'
                                      ? 'text-amber-400'
                                      : r.verdict?.overallCorrect
                                        ? 'text-emerald-400'
                                        : 'text-rose-400'
                                  }
                                >
                                  {r.executionStatus === 'FAILED_BEFORE_INFERENCE'
                                    ? 'FAILED_BEFORE_INFERENCE'
                                    : r.verdict?.overallCorrect
                                      ? 'CORRECT'
                                      : r.verdict?.failureCategory || 'NOT_SCORED'}
                                </span>
                              </td>
                            </tr>
                            {expanded && (
                              <tr className="bg-slate-950/90">
                                <td colSpan={7} className="px-4 py-3 space-y-2 text-[11px]">
                                  <div className="text-slate-400">
                                    Query: <span className="text-slate-200">{r.query}</span>
                                  </div>
                                  <div className="text-slate-400">
                                    Risposta SUT: <span className="text-slate-100 whitespace-pre-wrap">{r.finalAnswer}</span>
                                  </div>
                                  {r.generatedCode && (
                                    <div className="bg-slate-900/90 border border-slate-800 rounded p-2.5 space-y-1">
                                      <div className="text-[10px] font-mono uppercase text-slate-400">
                                        {isIt ? 'Script Python B4' : 'B4 Python Script'} ·{' '}
                                        <span className="text-cyan-400">{r.codegenEngine || 'sandbox'}</span>
                                      </div>
                                      <pre className="text-[11px] font-mono text-cyan-200 overflow-x-auto whitespace-pre-wrap">
                                        {r.generatedCode}
                                      </pre>
                                    </div>
                                  )}
                                  {(r.reasoningSummary || (r.semanticWarnings && r.semanticWarnings.length > 0) || r.cascadeEscalated) && (
                                    <div className="bg-slate-900/90 border border-slate-800 rounded p-2.5 space-y-1.5">
                                      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono uppercase text-slate-400">
                                        <span>{isIt ? 'B5/B6 Verifica & Cascade' : 'B5/B6 Verifier & Cascade'}</span>
                                        {r.cascadeEscalated && (
                                          <span className="text-amber-300">
                                            {isIt ? 'Escalation →' : 'Escalated →'} {r.cascadeEscalationModel || 'fallback'}
                                          </span>
                                        )}
                                      </div>
                                      {r.reasoningSummary && (
                                        <div className="text-slate-300 whitespace-pre-wrap">{r.reasoningSummary}</div>
                                      )}
                                      {r.semanticWarnings && r.semanticWarnings.length > 0 && (
                                        <div className="space-y-0.5 text-amber-300">
                                          {r.semanticWarnings.map((w, idx) => (
                                            <div key={idx}>• {w}</div>
                                          ))}
                                        </div>
                                      )}
                                    </div>
                                  )}
                                  {r.verdict && (
                                    <div className="text-slate-400 flex flex-wrap gap-x-4 gap-y-1">
                                      <span>mode={r.verdict.evaluationMode}</span>
                                      <span>tol={r.verdict.toleranceUsed}</span>
                                      {r.toolInvocationMode && <span>inv={r.toolInvocationMode}</span>}
                                      <span>
                                        checks: lbl={r.verdict.labelOk === null ? 'N/A' : r.verdict.labelOk ? '1' : '0'}{' '}
                                        map={r.verdict.mappingOk === null ? 'N/A' : r.verdict.mappingOk ? '1' : '0'}{' '}
                                        tool={r.verdict.toolOk === null ? 'N/A' : r.verdict.toolOk ? '1' : '0'}{' '}
                                        num={r.verdict.numberOk ? '1' : '0'}
                                        {r.verdict.decisionOk !== null ? ` dec=${r.verdict.decisionOk ? '1' : '0'}` : ''}
                                      </span>
                                      {r.verdict.notes.length > 0 && (
                                        <span className="text-amber-300">{r.verdict.notes.join(' · ')}</span>
                                      )}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* SUB-VIEW 3: CASUALWATT EVALUATOR AUDIT & MANUAL SANDBOX           */}
      {/* ================================================================= */}
      {subView === 'evaluator_audit' && <MudilabEvaluatorAuditPanel lang={lang} suiteDetail={suiteDetail} />}

      {/* ================================================================= */}
      {/* SUB-VIEW 4: SUITES, BIF ORACLE PROBE & EXTERNAL CERTIFIER         */}
      {/* ================================================================= */}
      {subView === 'datasets_certifier' && overview && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {overview.suites.map((s) => {
              const active = s.suiteId === selectedSuiteId;
              return (
                <button
                  key={s.suiteId}
                  type="button"
                  onClick={() => setSelectedSuiteId(s.suiteId)}
                  className={`text-left p-4 rounded-xl border transition-colors cursor-pointer ${
                    active ? 'bg-slate-900 border-emerald-500/70' : 'bg-slate-900/60 border-slate-800 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                    <span className="text-emerald-400 font-bold flex items-center gap-1">
                      <ShieldCheck className="w-3.5 h-3.5" />
                      {s.certified ? 'CERTIFIED' : 'REVIEW'}
                    </span>
                    <span className="text-slate-400">{s.totalTasks} tasks</span>
                  </div>
                  <div className="text-sm font-bold text-white mt-1.5">{s.title}</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">{s.domain}</div>
                  <div className="mt-3 pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] font-mono text-slate-400">
                    <span>
                      {s.baseNetwork.nodeCount} nodi · {s.baseNetwork.arcCount} archi
                    </span>
                    <span>{s.baseNetwork.sha256.slice(0, 8)}</span>
                  </div>
                </button>
              );
            })}
          </div>

          {activeNetwork && (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-white">
                      {isIt ? 'Sonda Oracolo Deterministico (Zero-LLM)' : 'Deterministic Oracle Probe (Zero-LLM)'}
                    </h3>
                    <p className="text-[11px] text-slate-400 font-mono">
                      {activeNetwork.name} ({networkVariant}) · {activeNetwork.engineBackend}
                    </p>
                  </div>
                  <select
                    value={networkVariant}
                    onChange={(e) => setNetworkVariant(e.target.value as 'base' | 'perturbed')}
                    className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-xs font-mono text-slate-200"
                  >
                    <option value="base">base</option>
                    <option value="perturbed">perturbed</option>
                  </select>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">Query Type</label>
                    <select
                      value={probeLabel}
                      onChange={(e) => setProbeLabel(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-slate-100"
                    >
                      <option value="backward_reasoning">backward_reasoning</option>
                      <option value="intervention">intervention (do)</option>
                      <option value="coherence">coherence</option>
                      <option value="counterfactual">counterfactual (bounds)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">Target Variable</label>
                    <select
                      value={probeTargetVar}
                      onChange={(e) => {
                        const v = e.target.value;
                        setProbeTargetVar(v);
                        const node = activeNetwork.nodes.find((n) => n.name === v);
                        if (node) setProbeTargetState(node.states[0] || '');
                      }}
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-slate-100"
                    >
                      {activeNetwork.nodes.map((n) => (
                        <option key={n.name} value={n.name}>
                          {n.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">Target State</label>
                    <select
                      value={probeTargetState}
                      onChange={(e) => setProbeTargetState(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-slate-100"
                    >
                      {(activeNetwork.nodes.find((n) => n.name === probeTargetVar)?.states || []).map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-mono uppercase text-slate-400">
                      {probeLabel === 'intervention' || probeLabel === 'counterfactual'
                        ? 'Intervention / Cause (do)'
                        : 'Observed Evidence'}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const first = activeNetwork.nodes[0];
                        if (first) {
                          setProbePairs((prev) => [...prev, { variable: first.name, state: first.states[0] || '' }]);
                        }
                      }}
                      className="flex items-center gap-1 text-[11px] font-mono text-emerald-400 hover:underline cursor-pointer"
                    >
                      <Plus className="w-3 h-3" /> {isIt ? 'Aggiungi evidenza' : 'Add evidence'}
                    </button>
                  </div>
                  {probePairs.map((pair, idx) => {
                    const node = activeNetwork.nodes.find((n) => n.name === pair.variable);
                    return (
                      <div key={idx} className="flex items-center gap-2">
                        <select
                          value={pair.variable}
                          onChange={(e) => {
                            const v = e.target.value;
                            const found = activeNetwork.nodes.find((n) => n.name === v);
                            setProbePairs((prev) =>
                              prev.map((p, pi) => (pi === idx ? { variable: v, state: found?.states[0] || '' } : p))
                            );
                          }}
                          className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-slate-100"
                        >
                          {activeNetwork.nodes.map((n) => (
                            <option key={n.name} value={n.name}>
                              {n.name}
                            </option>
                          ))}
                        </select>
                        <select
                          value={pair.state}
                          onChange={(e) => {
                            const st = e.target.value;
                            setProbePairs((prev) => prev.map((p, pi) => (pi === idx ? { ...p, state: st } : p)));
                          }}
                          className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-slate-100"
                        >
                          {(node?.states || []).map((st) => (
                            <option key={st} value={st}>
                              {st}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() => setProbePairs((prev) => prev.filter((_, pi) => pi !== idx))}
                          className="p-1.5 text-slate-500 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>

                <button
                  type="button"
                  disabled={probeLoading}
                  onClick={() => void handleRunProbe()}
                  className="w-full py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  {probeLoading
                    ? isIt
                      ? 'Calcolo oracolo...'
                      : 'Computing oracle...'
                    : isIt
                      ? 'Calcola Oracolo Causale Esatto'
                      : 'Compute Exact Causal Oracle'}
                </button>

                {probeError && (
                  <div className="p-2.5 rounded-lg bg-rose-950/40 border border-rose-500/40 text-xs font-mono text-rose-200">
                    {probeError}
                  </div>
                )}

                {probeResult && (
                  <div className="bg-slate-950 border border-emerald-500/40 rounded-lg p-3 space-y-1.5 text-xs font-mono">
                    <div className="text-emerald-400 font-bold">{String(probeResult.answer || '')}</div>
                    <div className="text-[11px] text-slate-400">
                      backend={String(probeResult.engineBackend || overview.engineBackend)} · method=
                      {String(probeResult.method || '')}
                      {probeResult.decision ? ` · decision=${String(probeResult.decision)}` : ''}
                    </div>
                  </div>
                )}
              </div>

              <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-4 flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-white">
                    {isIt ? 'Catalogo Nodi & Stati BIF' : 'BIF Nodes & States Catalog'}
                  </h3>
                  <span className="text-[11px] font-mono text-slate-400">
                    {activeNetwork.nodeCount} nodes · {activeNetwork.arcCount} arcs
                  </span>
                </div>
                <div className="max-h-[340px] overflow-y-auto border border-slate-800 rounded-lg divide-y divide-slate-800/70">
                  {activeNetwork.nodes.map((node) => (
                    <div key={node.name} className="px-3 py-2 text-xs font-mono bg-slate-950/50">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-100 font-semibold">{node.name}</span>
                        <span className="text-[10px] text-slate-500">
                          {node.parents.length > 0 ? `← ${node.parents.join(', ')}` : 'root'}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">{node.states.join(' | ')}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* External Dataset Uploader & Ground Truth Certifier */}
          <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-white">
                  {isIt
                    ? 'Importa & Certifica Dataset Esterno (.bif + opzionale .csv)'
                    : 'Import & Certify External Dataset (.bif + optional .csv)'}
                </h3>
                <p className="text-[11px] text-slate-400">
                  {isIt
                    ? 'Verifica aciclicità DAG, normalizzazione CPT (∑p=1 ± 1e-6), compatibilità colonne/stati CSV e genera automaticamente una batteria certificata con variante perturbata Dirichlet(1).'
                    : 'Verifies DAG acyclicity, CPT normalization (∑p=1 ± 1e-6), CSV schema alignment, and generates a certified suite with Dirichlet(1) perturbed variant.'}
                </p>
              </div>
              <span className="text-[11px] font-mono text-slate-400">bnlearn.com · BayesFusion · custom BIF</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">
                  {isIt ? 'Nome Suite' : 'Suite Name'}
                </label>
                <input
                  type="text"
                  value={extSuiteName}
                  onChange={(e) => setExtSuiteName(e.target.value)}
                  placeholder="es. alarm_bnlearn"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-xs font-mono text-slate-100"
                />
              </div>

              <div>
                <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">
                  {isIt ? 'Carica file .bif' : 'Upload .bif file'}
                </label>
                <label className="flex items-center justify-center gap-2 w-full bg-slate-950 border border-dashed border-slate-700 hover:border-emerald-500/60 rounded-lg px-3 py-2 text-xs text-slate-300 cursor-pointer">
                  <Upload className="w-3.5 h-3.5 text-emerald-400" />
                  <span>{extBifText ? `${extBifText.length} chars` : 'Select .bif'}</span>
                  <input
                    type="file"
                    accept=".bif,.txt"
                    className="hidden"
                    onChange={(e) => handleReadFile(e.target.files?.[0], setExtBifText)}
                  />
                </label>
              </div>

              <div>
                <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">
                  {isIt ? 'Carica .csv (opzionale)' : 'Upload .csv (optional)'}
                </label>
                <label className="flex items-center justify-center gap-2 w-full bg-slate-950 border border-dashed border-slate-700 hover:border-slate-500 rounded-lg px-3 py-2 text-xs text-slate-300 cursor-pointer">
                  <Upload className="w-3.5 h-3.5 text-slate-400" />
                  <span>{extCsvText ? `${extCsvText.length} chars` : 'Select .csv'}</span>
                  <input
                    type="file"
                    accept=".csv"
                    className="hidden"
                    onChange={(e) => handleReadFile(e.target.files?.[0], setExtCsvText)}
                  />
                </label>
              </div>
            </div>

            <textarea
              rows={4}
              value={extBifText}
              onChange={(e) => setExtBifText(e.target.value)}
              placeholder={
                isIt
                  ? 'Oppure incolla qui il contenuto del file .bif (es. network unknown { ... } variable ... probability ...)'
                  : 'Or paste .bif file contents here...'
              }
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-[11px] font-mono text-slate-200 focus:outline-none focus:border-emerald-500"
            />

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={extCertifying || !extBifText.trim()}
                onClick={() => void handleCertifyExternal(false)}
                className="px-3.5 py-2 rounded-lg border border-slate-700 bg-slate-950 hover:border-emerald-500/50 text-xs font-semibold text-slate-100 cursor-pointer disabled:opacity-50"
              >
                {isIt ? 'Verifica & Certifica (Anteprima)' : 'Verify & Certify (Preview)'}
              </button>
              <button
                type="button"
                disabled={extCertifying || !extBifText.trim()}
                onClick={() => void handleCertifyExternal(true)}
                className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {extCertifying
                  ? isIt
                    ? 'Certificazione...'
                    : 'Certifying...'
                  : isIt
                    ? 'Certifica & Salva come Suite'
                    : 'Certify & Save as Suite'}
              </button>
            </div>

            {extError && (
              <div className="p-3 rounded-lg bg-rose-950/40 border border-rose-500/40 text-xs font-mono text-rose-200">
                {extError}
              </div>
            )}

            {extResult && (
              <div
                className={`p-3 rounded-lg border text-xs font-mono space-y-1.5 ${
                  extResult.ok && extResult.certification?.status === 'CERTIFIED'
                    ? 'bg-emerald-950/25 border-emerald-500/40 text-emerald-200'
                    : 'bg-amber-950/25 border-amber-500/40 text-amber-200'
                }`}
              >
                {extResult.ok && extResult.certification ? (
                  <>
                    <div className="font-bold">
                      STATUS: {extResult.certification.status} · {extResult.certification.nodeCount} nodi ·{' '}
                      {extResult.certification.arcCount} archi · SHA-256 {extResult.certification.sha256.slice(0, 12)}
                    </div>
                    <div className="text-[11px]">
                      DAG aciclico: {String(extResult.certification.isAcyclic)} · CPT valide:{' '}
                      {String(extResult.certification.cptValid)}
                      {extResult.saved && extResult.suiteId
                        ? ` · Salvata come ${extResult.suiteId} (${extResult.generatedTasksCount} task certificati)`
                        : ''}
                    </div>
                    {extResult.certification.issues.length > 0 && (
                      <div className="text-rose-300">Issues: {extResult.certification.issues.join(' | ')}</div>
                    )}
                    {extResult.csvIssues && extResult.csvIssues.length > 0 && (
                      <div className="text-amber-300">CSV: {extResult.csvIssues.join(' | ')}</div>
                    )}
                  </>
                ) : (
                  <div>{extResult.error || 'Certification failed'}</div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* SUB-VIEW 5: ORIGINAL BUG REGISTER                                 */}
      {/* ================================================================= */}
      {subView === 'bug_register' && overview && (
        <div className="space-y-4">
          <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-4 space-y-3">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-white">
                  {isIt
                    ? 'Registro Problemi e Modifiche sui File Originali (mudilab_sut/original_ref/)'
                    : 'Original Files Bug & Modification Register (mudilab_sut/original_ref/)'}
                </h2>
                <p className="text-xs text-slate-400">
                  {isIt
                    ? 'I 6 file originali del professore restano intatti come baseline forense. Tutte le correzioni vivono in fixed_core/ con test di regressione.'
                    : 'The 6 original professor files remain untouched as forensic baseline. All fixes live in fixed_core/ with regression tests.'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={bugSearch}
                  onChange={(e) => setBugSearch(e.target.value)}
                  placeholder={isIt ? 'Filtra bug, file, sintomo...' : 'Filter bug, file, symptom...'}
                  className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100"
                />
                <select
                  value={bugSeverity}
                  onChange={(e) => setBugSeverity(e.target.value as 'all' | 'bloccante' | 'critica' | 'alta')}
                  className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-100"
                >
                  <option value="all">all severities</option>
                  <option value="bloccante">bloccante</option>
                  <option value="critica">critica</option>
                  <option value="alta">alta</option>
                </select>
                <button
                  type="button"
                  onClick={() =>
                    triggerFileDownload('REGISTRO_PROBLEMI_E_MODIFICHE_ORIGINALI.md', overview.bugLogMarkdown)
                  }
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono text-slate-200 hover:border-emerald-500/50 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> .md
                </button>
              </div>
            </div>

            <div className="overflow-x-auto border border-slate-800 rounded-lg">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-950 border-b border-slate-800 text-[10px] font-mono uppercase text-slate-400">
                    <th className="px-3 py-2">ID</th>
                    <th className="px-3 py-2">File & Righe</th>
                    <th className="px-3 py-2">Severità</th>
                    <th className="px-3 py-2">Sintomo & Causa Radice</th>
                    <th className="px-3 py-2">Fix Applicato & Test</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {filteredBugs.map((bug) => (
                    <tr key={bug.id} className="align-top hover:bg-slate-950/50">
                      <td className="px-3 py-2.5 font-mono font-bold text-white whitespace-nowrap">{bug.id}</td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-slate-300">
                        <div>{bug.file}</div>
                        <div className="text-slate-500">
                          L{bug.lines} · {bug.category}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] uppercase whitespace-nowrap">
                        <span
                          className={
                            bug.severity === 'bloccante'
                              ? 'text-rose-400 font-bold'
                              : bug.severity === 'critica'
                                ? 'text-amber-400 font-bold'
                                : 'text-cyan-400 font-semibold'
                          }
                        >
                          {bug.severity}
                        </span>
                        <div className="text-emerald-400 text-[10px] mt-0.5">{bug.status}</div>
                      </td>
                      <td className="px-3 py-2.5 space-y-1 text-slate-300">
                        <div className="font-semibold text-slate-100">{bug.symptom}</div>
                        <div className="text-[11px] text-slate-400">{bug.rootCause}</div>
                      </td>
                      <td className="px-3 py-2.5 space-y-1 text-slate-300">
                        <div>{bug.fixApplied}</div>
                        <div className="text-[11px] font-mono text-emerald-400">{bug.regressionTest}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setShowFullBugMd((v) => !v)}
                className="text-xs font-mono text-emerald-400 hover:underline cursor-pointer"
              >
                {showFullBugMd
                  ? isIt
                    ? 'Nascondi documento Markdown completo'
                    : 'Hide full Markdown document'
                  : isIt
                    ? 'Mostra REGISTRO_PROBLEMI_E_MODIFICHE_ORIGINALI.md completo'
                    : 'Show full REGISTRO_PROBLEMI_E_MODIFICHE_ORIGINALI.md'}
              </button>
              {showFullBugMd && (
                <div className="mt-3 p-4 rounded-xl bg-slate-950/80 border border-slate-800">
                  <SimpleMarkdownViewer markdown={overview.bugLogMarkdown} />
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* SUB-VIEW 6: THESIS REPORT & 321-RUN HISTORICAL AUDIT              */}
      {/* ================================================================= */}
      {subView === 'thesis_report' && overview && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 font-mono tabular-nums">
            <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-4">
              <div className="text-[10px] uppercase text-slate-400">Baseline Drive (b_composta)</div>
              <div className="text-xl font-bold text-white mt-1">
                {overview.historical321Audit.totalCorrect}/{overview.historical321Audit.totalRuns} (
                {(overview.historical321Audit.overallAccuracy * 100).toFixed(1)}%)
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">{overview.historical321Audit.model}</div>
            </div>

            <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-4">
              <div className="text-[10px] uppercase text-slate-400">ECPC Complessivo</div>
              <div className="text-xl font-bold text-amber-300 mt-1">
                {overview.historical321Audit.overallEcpcJ.toFixed(1)} J/c
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                ~{(overview.historical321Audit.totalEnergyApproxJ / 1000).toFixed(1)} kJ totali
              </div>
            </div>

            <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-4">
              <div className="text-[10px] uppercase text-slate-400">Split dev vs held-out</div>
              <div className="text-xl font-bold text-slate-100 mt-1">39.5% vs 32.1%</div>
              <div className="text-[11px] text-slate-400 mt-0.5">797.4 vs 964.9 J/c</div>
            </div>

            <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-4">
              <div className="text-[10px] uppercase text-slate-400">Collo di Bottiglia</div>
              <div className="text-xl font-bold text-rose-400 mt-1">100% Traduzione</div>
              <div className="text-[11px] text-slate-400 mt-0.5">Classif. 100% · Calc. 100%</div>
            </div>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-4 space-y-3">
              <h3 className="text-sm font-semibold text-white">
                {isIt ? 'Audit 321 Run Storici per Ramo Causale' : 'Historical 321-Run Audit by Causal Branch'}
              </h3>
              <div className="overflow-x-auto border border-slate-800 rounded-lg">
                <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
                  <thead>
                    <tr className="bg-slate-950 border-b border-slate-800 text-[10px] uppercase text-slate-400">
                      <th className="px-3 py-2">Ramo</th>
                      <th className="px-3 py-2">Corrette / n</th>
                      <th className="px-3 py-2">Accuracy</th>
                      <th className="px-3 py-2">ECPC (J/c)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {overview.historical321Audit.branches.map((b) => (
                      <tr key={b.branch}>
                        <td className="px-3 py-2 font-semibold text-slate-100">{b.branch}</td>
                        <td className="px-3 py-2 text-slate-300">
                          {b.correct}/{b.n}
                        </td>
                        <td className="px-3 py-2 text-slate-200">{(b.accuracy * 100).toFixed(1)}%</td>
                        <td className="px-3 py-2 text-amber-300 font-semibold">{b.ecpcJ.toFixed(1)} J</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="p-3 rounded-lg bg-slate-950 border border-slate-800 text-xs space-y-1">
                <div className="font-mono text-[11px] font-bold text-amber-300">
                  DISCREPANZA VALUTATORI (3 NOV): {overview.historical321Audit.evaluatorDiscrepancy.publishedCorrect} vs{' '}
                  {overview.historical321Audit.evaluatorDiscrepancy.hardenedPassiCorrect} (-
                  {overview.historical321Audit.evaluatorDiscrepancy.gapRows} righe)
                </div>
                <p className="text-slate-300 leading-relaxed">
                  {overview.historical321Audit.evaluatorDiscrepancy.explanation}
                </p>
              </div>
            </div>

            <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-4 space-y-3">
              <h3 className="text-sm font-semibold text-white">
                {isIt ? 'Tassonomia Errori su Held-Out (163 errori)' : 'Held-Out Failure Taxonomy (163 errors)'}
              </h3>
              <div className="space-y-2.5">
                {overview.historical321Audit.failureTaxonomyHeldOut163.map((item) => (
                  <div key={item.category} className="space-y-1">
                    <div className="flex items-center justify-between text-xs gap-2">
                      <span className="text-slate-200">{item.category}</span>
                      <span className="font-mono text-slate-300 shrink-0 tabular-nums">
                        {item.count} ({item.sharePct.toFixed(1)}%)
                      </span>
                    </div>
                    <div className="w-full h-2 bg-slate-950 border border-slate-800 rounded-sm overflow-hidden">
                      <div className="h-full bg-rose-500/80" style={{ width: `${item.sharePct}%` }} />
                    </div>
                  </div>
                ))}
              </div>

              <div className="pt-2 border-t border-slate-800 grid grid-cols-3 gap-2 text-center font-mono text-xs tabular-nums">
                <div className="bg-slate-950 border border-slate-800 rounded-lg p-2">
                  <div className="text-[10px] text-slate-500">1. Classif.</div>
                  <div className="text-emerald-400 font-bold">321/321 (100%)</div>
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-lg p-2">
                  <div className="text-[10px] text-slate-500">2. Traduz.</div>
                  <div className="text-rose-400 font-bold">109/321 (34%)</div>
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-lg p-2">
                  <div className="text-[10px] text-slate-500">3. Calcolo|Map</div>
                  <div className="text-emerald-400 font-bold">109/109 (100%)</div>
                </div>
              </div>
            </div>
          </div>

          <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800">
              <div>
                <h3 className="text-sm font-bold text-white">
                  Relazione_NCAS_Audit_e_Disegno_Sperimentale.md
                </h3>
                <p className="text-[11px] text-slate-400">
                  {isIt
                    ? 'Documento tecnico-scientifico per la tesi: audit originale, 321 run storici, confronto versioni Drive/GitHub, certificazione ground truth e protocollo Track A vs Track B.'
                    : 'Thesis technical report: original audit, 321 historical runs, Drive/GitHub version assessment, ground truth certification, and Track A vs Track B protocol.'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowFullReportMd((v) => !v)}
                  className="px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono text-slate-200 cursor-pointer"
                >
                  {showFullReportMd ? (isIt ? 'Comprimi' : 'Collapse') : isIt ? 'Espandi' : 'Expand'}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    triggerFileDownload(
                      'Relazione_NCAS_Audit_e_Disegno_Sperimentale.md',
                      overview.thesisReportMarkdown
                    )
                  }
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  {isIt ? 'Scarica Relazione (.md)' : 'Download Report (.md)'}
                </button>
              </div>
            </div>

            {showFullReportMd && (
              <div className="p-4 rounded-xl bg-slate-950/75 border border-slate-800 max-h-[680px] overflow-y-auto">
                <SimpleMarkdownViewer markdown={overview.thesisReportMarkdown} />
              </div>
            )}
          </div>
        </div>
      )}
      {subView === 'generalization' && (
        <GeneralizationLabPanel
          lang={lang}
          serverConfig={serverConfig}
          llamaServerStatus={llamaServerStatus}
        />
      )}
    </div>
  );
};
