import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Play,
  RefreshCw,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
  XCircle
} from 'lucide-react';
import type { Language, OllamaServerConfig } from '../types';
import type { LlamaServerStatusSnapshot } from './LlamaServerControlCard';
import {
  fetchGeneralizationCatalog,
  listSavedGeneralizationResults,
  loadSavedGeneralizationResult,
  probeGeneralizationTask,
  runGeneralizationCampaignStream,
  type GeneralizationCatalogResponse,
  type GeneralizationRunReport,
  type GeneralizationStrategyId,
  type GeneralizationStreamEvent,
  type GeneralizationSuiteType,
  type SavedGeneralizationResultInfo,
  type ScmTask,
  type SmtTask
} from '../services/ncasGeneralizationClient';

interface TerminalLine {
  id: number;
  time: string;
  level: 'info' | 'pass' | 'fail' | 'warn' | 'error';
  text: string;
}

interface GeneralizationLabPanelProps {
  lang: Language;
  serverConfig: OllamaServerConfig;
  llamaServerStatus: LlamaServerStatusSnapshot | null;
}

const ALL_STRATEGIES: Array<{ id: GeneralizationStrategyId; labelIt: string; labelEn: string }> = [
  { id: 'C0_direct_llm', labelIt: 'C0 · Diretto (Zero-Tool)', labelEn: 'C0 · Direct (Zero-Tool)' },
  { id: 'B3_py_single_pass', labelIt: 'B3 · JSON Single-Pass', labelEn: 'B3 · JSON Single-Pass' },
  {
    id: 'B5_py_constrained_verified',
    labelIt: 'B5 · GBNF/llguidance + Verificatore',
    labelEn: 'B5 · GBNF/llguidance + Verifier'
  }
];

export const GeneralizationLabPanel: React.FC<GeneralizationLabPanelProps> = ({
  lang,
  serverConfig,
  llamaServerStatus
}) => {
  const isIt = lang === 'it';
  const [catalog, setCatalog] = useState<GeneralizationCatalogResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [suiteType, setSuiteType] = useState<GeneralizationSuiteType>('scm_continuous');
  const [splitFilter, setSplitFilter] = useState<'held-out' | 'dev' | 'all'>('held-out');
  const [variantFilter, setVariantFilter] = useState<'all' | 'base' | 'perturbed' | 'isomorphic'>('all');
  const [selectedTaskId, setSelectedTaskId] = useState<string>('');

  const [probeResult, setProbeResult] = useState<Record<string, unknown> | null>(null);
  const [probing, setProbing] = useState(false);

  const [backend, setBackend] = useState<'ollama' | 'llamacpp'>(
    llamaServerStatus?.running ? 'llamacpp' : 'ollama'
  );
  const [modelName, setModelName] = useState<string>(
    llamaServerStatus?.activeModel || llamaServerStatus?.model || 'qwen3.5:4b'
  );
  const [selectedStrategies, setSelectedStrategies] = useState<GeneralizationStrategyId[]>([
    'C0_direct_llm',
    'B3_py_single_pass',
    'B5_py_constrained_verified'
  ]);
  const [taskLimit, setTaskLimit] = useState<number>(6);
  const [useBridge, setUseBridge] = useState<boolean>(true);
  const [runningCampaign, setRunningCampaign] = useState(false);
  const [campaignError, setCampaignError] = useState<string | null>(null);
  const [campaignReport, setCampaignReport] = useState<GeneralizationRunReport | null>(null);
  const [savedResults, setSavedResults] = useState<SavedGeneralizationResultInfo[]>([]);
  const [progress, setProgress] = useState<{
    done: number;
    total: number;
    currentLabel: string;
    startedAtMs: number | null;
    liveByStrategy: Record<string, { done: number; correct: number }>;
  }>({
    done: 0,
    total: 0,
    currentLabel: '',
    startedAtMs: null,
    liveByStrategy: {}
  });
  const [terminalLines, setTerminalLines] = useState<TerminalLine[]>([]);
  const terminalRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const lineIdRef = useRef<number>(1);

  const appendTerminal = (level: TerminalLine['level'], text: string) => {
    const now = new Date();
    const time = now.toTimeString().slice(0, 8);
    const id = lineIdRef.current++;
    setTerminalLines((prev) => [...prev.slice(-299), { id, time, level, text }]);
  };

  useEffect(() => {
    if (terminalRef.current) {
      terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
    }
  }, [terminalLines]);

  const refreshSavedResults = async () => {
    try {
      const list = await listSavedGeneralizationResults();
      setSavedResults(list);
    } catch {
      // Ignore transient list errors
    }
  };

  const loadCatalog = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [data, saved] = await Promise.all([
        fetchGeneralizationCatalog(),
        listSavedGeneralizationResults()
      ]);
      setCatalog(data);
      setSavedResults(saved);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Errore caricamento batterie');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadCatalog();
  }, []);

  useEffect(() => {
    if (llamaServerStatus?.running) {
      setBackend('llamacpp');
      const active = llamaServerStatus.activeModel || llamaServerStatus.model;
      if (active) setModelName(active);
    }
  }, [llamaServerStatus?.running, llamaServerStatus?.activeModel, llamaServerStatus?.model]);

  const filteredTasks = useMemo(() => {
    if (!catalog) return [];
    const rawList = suiteType === 'scm_continuous' ? catalog.scm.tasks : catalog.smt.tasks;
    return rawList.filter((t) => {
      if (splitFilter !== 'all' && t.split !== splitFilter) return false;
      if (variantFilter !== 'all' && t.variant !== variantFilter) return false;
      return true;
    });
  }, [catalog, suiteType, splitFilter, variantFilter]);

  useEffect(() => {
    if (filteredTasks.length > 0 && !filteredTasks.some((t) => t.taskId === selectedTaskId)) {
      setSelectedTaskId(filteredTasks[0].taskId);
      setProbeResult(null);
    }
  }, [filteredTasks, selectedTaskId]);

  const activeTask = useMemo(
    () => filteredTasks.find((t) => t.taskId === selectedTaskId) || null,
    [filteredTasks, selectedTaskId]
  );

  const handleProbe = async () => {
    if (!activeTask) return;
    setProbing(true);
    setCampaignError(null);
    try {
      const out = await probeGeneralizationTask(suiteType, activeTask.taskId);
      setProbeResult(out);
    } catch (err) {
      setCampaignError(err instanceof Error ? err.message : 'Probe fallito');
    } finally {
      setProbing(false);
    }
  };

  const toggleStrategy = (id: GeneralizationStrategyId) => {
    setSelectedStrategies((prev) =>
      prev.includes(id) ? (prev.length > 1 ? prev.filter((x) => x !== id) : prev) : [...prev, id]
    );
  };

  const handleAbortCampaign = () => {
    if (abortRef.current) {
      abortRef.current.abort();
      appendTerminal('warn', isIt ? 'Interruzione richiesta dall’utente...' : 'Cancellation requested by user...');
    }
  };

  const handleRunCampaign = async () => {
    const controller = new AbortController();
    abortRef.current = controller;
    setRunningCampaign(true);
    setCampaignError(null);
    setCampaignReport(null);
    setTerminalLines([]);

    const expectedTasks =
      taskLimit > 0 ? Math.min(taskLimit, filteredTasks.length) : filteredTasks.length;
    const expectedTotal = selectedStrategies.length * expectedTasks;
    setProgress({
      done: 0,
      total: expectedTotal,
      currentLabel: isIt ? 'Inizializzazione runner Python...' : 'Initializing Python runner...',
      startedAtMs: Date.now(),
      liveByStrategy: {}
    });

    const host =
      backend === 'llamacpp'
        ? llamaServerStatus?.targetUrl || 'http://127.0.0.1:8081'
        : serverConfig.host || 'http://localhost:11434';
    const effModel = modelName.trim() || 'qwen3.5:4b';

    appendTerminal(
      'info',
      `INIT  suite=${suiteType} | split=${splitFilter} | variant=${variantFilter} | model=${effModel} (${backend} @ ${host})`
    );

    const handleStreamEvent = (ev: GeneralizationStreamEvent) => {
      if (ev.type === 'start') {
        setProgress((prev) => ({
          ...prev,
          total: ev.total,
          currentLabel: `${ev.suiteId} · ${ev.tasksCount} task × ${ev.strategies.length} strategie`
        }));
        appendTerminal(
          'info',
          `START ${ev.suiteId} | ${ev.total} run (${ev.tasksCount} task × ${ev.strategies.join(', ')}) | bridge=${ev.bridgeActive ? 'ON' : 'OFF'}`
        );
      } else if (ev.type === 'task_start') {
        const tag = `[${String(ev.index).padStart(2, '0')}/${String(ev.total).padStart(2, '0')}]`;
        setProgress((prev) => ({
          ...prev,
          total: ev.total,
          currentLabel: `${ev.strategyId} · ${ev.taskId} (${ev.variant})`
        }));
        appendTerminal('info', `${tag} RUN   ${ev.strategyId} · ${ev.taskId} (${ev.variant}/${ev.split})`);
      } else if (ev.type === 'task_done') {
        const r = ev.run;
        const ok = Boolean(r.verdict.overall_correct);
        const tag = `[${String(ev.index).padStart(2, '0')}/${String(ev.total).padStart(2, '0')}]`;
        const energyPart = r.energyJoules != null ? ` | ${r.energyJoules.toFixed(1)} J` : '';
        const repairPart = r.repairs > 0 ? ` | repair=${r.repairs}` : '';
        const valPart =
          r.verdict.extracted_status !== undefined
            ? ` | pred=${r.verdict.extracted_status ?? 'null'} vs gt=${r.verdict.expected_status ?? '?'}`
            : r.verdict.extracted_value !== undefined
              ? ` | pred=${String(r.verdict.extracted_value)} vs gt=${String(r.verdict.expected_value)}`
              : '';
        appendTerminal(
          ok ? 'pass' : 'fail',
          `${tag} ${ok ? 'PASS ' : 'FAIL '} ${r.strategyId} · ${r.taskId} | ${r.verdict.failure_category} | ${r.latencyMs.toFixed(0)} ms${energyPart}${repairPart}${valPart}`
        );
        setProgress((prev) => {
          const curStrat = prev.liveByStrategy[r.strategyId] || { done: 0, correct: 0 };
          return {
            ...prev,
            done: ev.index,
            total: ev.total,
            liveByStrategy: {
              ...prev.liveByStrategy,
              [r.strategyId]: {
                done: curStrat.done + 1,
                correct: curStrat.correct + (ok ? 1 : 0)
              }
            }
          };
        });
      } else if (ev.type === 'complete') {
        setCampaignReport(ev.report);
        setProgress((prev) => ({
          ...prev,
          done: prev.total || ev.report.runs.length,
          currentLabel: isIt ? 'Completato' : 'Completed'
        }));
        appendTerminal(
          'pass',
          `DONE  ${ev.report.runs.length} run completati${ev.report.savedPath ? ` · salvato in ${ev.report.savedPath}` : ''}`
        );
        void refreshSavedResults();
      } else if (ev.type === 'stderr' || ev.type === 'log') {
        appendTerminal('warn', ev.message);
      } else if (ev.type === 'error') {
        appendTerminal('error', `ERR   ${ev.error}`);
        setCampaignError(ev.error);
      }
    };

    try {
      await runGeneralizationCampaignStream(
        {
          suiteType,
          strategies: selectedStrategies,
          model: effModel,
          backend,
          host,
          split: splitFilter,
          variant: variantFilter,
          limit: taskLimit > 0 ? taskLimit : undefined,
          noThink: true,
          useBridge
        },
        handleStreamEvent,
        controller.signal
      );
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        appendTerminal('warn', isIt ? 'Campagna annullata.' : 'Campaign cancelled.');
      } else {
        const msg = err instanceof Error ? err.message : 'Esecuzione campagna fallita';
        setCampaignError(msg);
        appendTerminal('error', `ERR   ${msg}`);
      }
    } finally {
      abortRef.current = null;
      setRunningCampaign(false);
    }
  };

  const handleLoadSavedReport = async (fileName: string) => {
    if (!fileName) return;
    setCampaignError(null);
    try {
      const rep = await loadSavedGeneralizationResult(fileName);
      setCampaignReport(rep);
    } catch (err) {
      setCampaignError(err instanceof Error ? err.message : 'Errore apertura file salvato');
    }
  };

  const downloadReport = (format: 'json' | 'md') => {
    if (!campaignReport) return;
    const safeModel = campaignReport.model.replace(/[^a-zA-Z0-9._-]+/g, '_');
    const baseName = `ncas_gen_${campaignReport.suiteType}_${campaignReport.split}_${safeModel}`;
    let content = '';
    let mime = 'application/json';
    if (format === 'json') {
      content = JSON.stringify(campaignReport, null, 2);
    } else {
      mime = 'text/markdown';
      const lines = [
        `# ${campaignReport.suiteId} — ${campaignReport.model} (${campaignReport.backend})`,
        '',
        '| Strategia | Accuratezza | Base / Variante | Latenza media | ECPC | Repair |',
        '|---|---:|---:|---:|---:|---:|'
      ];
      for (const sid of campaignReport.strategies) {
        const row = campaignReport.summaryByStrategy[sid];
        if (!row) continue;
        const bAcc = row.byVariant.base ? `${(row.byVariant.base.accuracy * 100).toFixed(1)}%` : '—';
        const altKey = row.byVariant.perturbed ? 'perturbed' : 'isomorphic';
        const vAcc = row.byVariant[altKey] ? `${(row.byVariant[altKey].accuracy * 100).toFixed(1)}%` : '—';
        const ecpc = row.ecpcJoulesPerCorrect != null ? `${row.ecpcJoulesPerCorrect.toFixed(2)} J/corr` : '—';
        lines.push(
          `| \`${sid}\` | ${(row.accuracy * 100).toFixed(1)}% (${row.correct}/${row.n}) | ${bAcc} / ${vAcc} | ${row.meanLatencyMs.toFixed(0)} ms | ${ecpc} | ${row.repairsTotal} |`
        );
      }
      content = lines.join('\n');
    }
    const blob = new Blob([content], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${baseName}.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (loading) {
    return (
      <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-6 text-xs font-mono text-slate-300">
        {isIt ? 'Caricamento batterie SCM continui e vincoli SMT...' : 'Loading continuous SCM and SMT constraint suites...'}
      </div>
    );
  }

  if (loadError || !catalog) {
    return (
      <div className="bg-rose-950/30 border border-rose-500/40 rounded-xl p-5 text-xs text-rose-200 flex items-center justify-between gap-3">
        <span>{loadError || 'Catalog unavailable'}</span>
        <button
          type="button"
          onClick={() => void loadCatalog()}
          className="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 cursor-pointer"
        >
          {isIt ? 'Riprova' : 'Retry'}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header strip */}
      <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-white">
            {isIt
              ? 'Generalizzazione oltre le reti bayesiane discrete: SCM continui e vincoli SMT'
              : 'Generalization Beyond Discrete BNs: Continuous SCMs & SMT Constraints'}
          </h3>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <span>
              {isIt ? 'Motore SCM' : 'SCM Engine'}: <span className="font-mono text-slate-200">{catalog.capabilities.scmBackend}</span>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {isIt ? 'Motore SMT' : 'SMT Engine'}: <span className="font-mono text-slate-200">{catalog.capabilities.smtBackend}</span>
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {catalog.scm.summary.totalTasks} SCM / {catalog.smt.summary.totalTasks} SMT
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-950 border border-slate-800 rounded-lg">
          <button
            type="button"
            onClick={() => {
              setSuiteType('scm_continuous');
              setVariantFilter('all');
              setCampaignReport(null);
            }}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer transition-colors ${
              suiteType === 'scm_continuous'
                ? 'bg-emerald-500 text-slate-950 font-semibold'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            {isIt ? '01. SCM Continui (24)' : '01. Continuous SCM (24)'}
          </button>
          <button
            type="button"
            onClick={() => {
              setSuiteType('smt_constraints');
              setVariantFilter('all');
              setCampaignReport(null);
            }}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer transition-colors ${
              suiteType === 'smt_constraints'
                ? 'bg-emerald-500 text-slate-950 font-semibold'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            {isIt ? '02. Vincoli SMT / Z3 (24)' : '02. SMT / Z3 Constraints (24)'}
          </button>
        </div>
      </div>

      {/* Asymmetric Split Console: Left Task & Probe, Right Paired Campaign Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Left: Task Selector & Deterministic Oracle Probe */}
        <div className="lg:col-span-7 bg-slate-900/70 border border-slate-800 rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800">
            <span className="text-xs font-semibold text-slate-200">
              {isIt ? 'Batteria e ispezione oracolo deterministico' : 'Suite & Deterministic Oracle Probe'}
            </span>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                value={splitFilter}
                onChange={(e) => setSplitFilter(e.target.value as 'held-out' | 'dev' | 'all')}
                className="bg-slate-950 border border-slate-700 rounded-md px-2 py-1 text-slate-200 font-mono text-xs"
              >
                <option value="held-out">held-out</option>
                <option value="dev">dev</option>
                <option value="all">all splits</option>
              </select>
              <select
                value={variantFilter}
                onChange={(e) => setVariantFilter(e.target.value as 'all' | 'base' | 'perturbed' | 'isomorphic')}
                className="bg-slate-950 border border-slate-700 rounded-md px-2 py-1 text-slate-200 font-mono text-xs"
              >
                <option value="all">all variants</option>
                <option value="base">base</option>
                {suiteType === 'scm_continuous' ? (
                  <option value="perturbed">perturbed (anti-mem)</option>
                ) : (
                  <option value="isomorphic">isomorphic (anti-mem)</option>
                )}
              </select>
            </div>
          </div>

          <div className="max-h-56 overflow-y-auto border border-slate-800 rounded-lg divide-y divide-slate-800/80 bg-slate-950/60">
            {filteredTasks.map((t) => {
              const selected = t.taskId === selectedTaskId;
              const isScm = suiteType === 'scm_continuous';
              const metaText = isScm
                ? `${(t as ScmTask).ramo} · ${(t as ScmTask).targetVar}`
                : `${(t as SmtTask).queryType} · ${(t as SmtTask).expectedStatus}`;
              return (
                <button
                  key={t.taskId}
                  type="button"
                  onClick={() => {
                    setSelectedTaskId(t.taskId);
                    setProbeResult(null);
                  }}
                  className={`w-full text-left px-3 py-2 text-xs transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                    selected ? 'bg-slate-800/90 text-white' : 'text-slate-300 hover:bg-slate-900'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="font-mono text-[11px] text-emerald-400">
                      {t.taskId} · {t.variant} · {t.split}
                    </div>
                    <div className="truncate text-slate-200">{t.query}</div>
                  </div>
                  <span className="font-mono text-[11px] text-slate-400 shrink-0">{metaText}</span>
                </button>
              );
            })}
          </div>

          {activeTask && (
            <div className="space-y-2 pt-1">
              <div className="text-xs text-slate-300 leading-relaxed bg-slate-950 border border-slate-800 rounded-lg p-3">
                {activeTask.query}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-mono text-slate-400">
                  {suiteType === 'scm_continuous'
                    ? `GT: ${(activeTask as ScmTask).expectedDecision ?? (activeTask as ScmTask).expectedValue}`
                    : `GT: ${(activeTask as SmtTask).expectedStatus}${
                        (activeTask as SmtTask).expectedObjective != null
                          ? ` · obj=${(activeTask as SmtTask).expectedObjective}`
                          : ''
                      }`}
                </span>
                <button
                  type="button"
                  disabled={probing}
                  onClick={() => void handleProbe()}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-white cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  <Terminal className="w-3.5 h-3.5 text-emerald-400" />
                  {probing
                    ? isIt
                      ? 'Risoluzione...'
                      : 'Solving...'
                    : isIt
                      ? 'Esegui Solver Deterministico'
                      : 'Run Deterministic Solver'}
                </button>
              </div>
              {probeResult && (
                <pre className="text-[11px] font-mono text-slate-200 bg-slate-950 border border-slate-800 rounded-lg p-3 max-h-56 overflow-auto whitespace-pre-wrap">
                  {JSON.stringify(probeResult.result, null, 2)}
                </pre>
              )}
            </div>
          )}
        </div>

        {/* Right: Live Paired Experiment Controls */}
        <div className="lg:col-span-5 bg-slate-900/70 border border-slate-800 rounded-xl p-4 space-y-3">
          <div className="pb-2 border-b border-slate-800">
            <h4 className="text-xs font-semibold text-white">
              {isIt ? 'Campagna appaiata live (C0 vs B3 vs B5)' : 'Live Paired Campaign (C0 vs B3 vs B5)'}
            </h4>
            <p className="text-[11px] text-slate-400 mt-0.5">
              {isIt
                ? 'Confronto diretto senza solver (C0) vs estrazione libera (B3) vs schema GBNF/llguidance + verificatore (B5).'
                : 'Direct zero-tool (C0) vs unconstrained JSON (B3) vs GBNF/llguidance schema + verifier (B5).'}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Backend LLM</label>
              <select
                value={backend}
                onChange={(e) => setBackend(e.target.value as 'ollama' | 'llamacpp')}
                className="w-full bg-slate-950 border border-slate-700 rounded-md px-2.5 py-1.5 text-slate-200 font-mono text-xs"
              >
                <option value="ollama">Ollama (/api/chat)</option>
                <option value="llamacpp">llama-server (GBNF/llguidance)</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">
                {isIt ? 'Modello' : 'Model'}
              </label>
              <input
                type="text"
                value={modelName}
                onChange={(e) => setModelName(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-md px-2.5 py-1.5 text-slate-200 font-mono text-xs"
                placeholder="qwen3.5:4b"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="block text-[11px] text-slate-400">
              {isIt ? 'Strategie da confrontare' : 'Strategies to compare'}
            </span>
            <div className="space-y-1">
              {ALL_STRATEGIES.map((st) => {
                const checked = selectedStrategies.includes(st.id);
                return (
                  <label
                    key={st.id}
                    className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer py-0.5"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleStrategy(st.id)}
                      className="accent-emerald-500"
                    />
                    <span>{isIt ? st.labelIt : st.labelEn}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">
                {isIt ? 'Limite task (0 = tutti)' : 'Task limit (0 = all)'}
              </label>
              <input
                type="number"
                min={0}
                max={24}
                value={taskLimit}
                onChange={(e) => setTaskLimit(Math.max(0, Number(e.target.value) || 0))}
                className="w-full bg-slate-950 border border-slate-700 rounded-md px-2.5 py-1.5 text-slate-200 font-mono tabular-nums text-xs"
              />
            </div>
            <div className="flex items-end pb-1">
              <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={useBridge}
                  onChange={(e) => setUseBridge(e.target.checked)}
                  className="accent-emerald-500"
                />
                <span>{isIt ? 'Misura energia CasualWatt' : 'CasualWatt Bridge energy'}</span>
              </label>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={runningCampaign}
              onClick={() => void handleRunCampaign()}
              className="flex-1 flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              {runningCampaign ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
              {runningCampaign
                ? isIt
                  ? 'Esecuzione campagna live...'
                  : 'Running live campaign...'
                : isIt
                  ? 'Avvia Test Appaiato Live'
                  : 'Run Paired Live Test'}
            </button>
            {runningCampaign && (
              <button
                type="button"
                onClick={handleAbortCampaign}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-rose-500/50 bg-rose-950/40 hover:bg-rose-900/50 text-rose-200 text-xs font-semibold cursor-pointer whitespace-nowrap"
              >
                <Square className="w-3 h-3" />
                Stop
              </button>
            )}
          </div>

          {campaignError && (
            <div className="bg-rose-950/30 border border-rose-500/40 rounded-lg p-2.5 text-xs text-rose-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{campaignError}</span>
            </div>
          )}

          {savedResults.length > 0 && (
            <div className="pt-2 border-t border-slate-800 space-y-1">
              <label className="block text-[11px] text-slate-400">
                {isIt ? 'Campagne salvate su disco' : 'Saved campaign files'} ({savedResults.length})
              </label>
              <select
                defaultValue=""
                onChange={(e) => {
                  if (e.target.value) void handleLoadSavedReport(e.target.value);
                }}
                className="w-full bg-slate-950 border border-slate-700 rounded-md px-2.5 py-1.5 text-slate-200 font-mono text-[11px]"
              >
                <option value="">
                  {isIt ? 'Seleziona un report salvato da aprire...' : 'Select a saved report to open...'}
                </option>
                {savedResults.map((item) => (
                  <option key={item.fileName} value={item.fileName}>
                    {item.fileName}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>

      {/* Live Progress Bar & Streaming Terminal */}
      {(runningCampaign || terminalLines.length > 0) && (
        <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-white">
              <Terminal className="w-4 h-4 text-emerald-400" />
              <span>
                {runningCampaign
                  ? isIt
                    ? 'Avanzamento campagna live'
                    : 'Live campaign progress'
                  : isIt
                    ? 'Terminale esecuzione campagna'
                    : 'Campaign execution terminal'}
              </span>
            </div>
            <div className="flex items-center gap-3 text-[11px] font-mono tabular-nums text-slate-300">
              <span>
                {progress.done}/{progress.total || 0}{' '}
                {progress.total > 0 ? `(${Math.round((progress.done / progress.total) * 100)}%)` : ''}
              </span>
              {!runningCampaign && terminalLines.length > 0 && (
                <button
                  type="button"
                  onClick={() => setTerminalLines([])}
                  className="flex items-center gap-1 text-slate-400 hover:text-slate-200 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                  {isIt ? 'Pulisci' : 'Clear'}
                </button>
              )}
            </div>
          </div>

          {/* Progress bar track */}
          <div className="space-y-1.5">
            <div className="w-full h-2 bg-slate-950 border border-slate-800 rounded-full overflow-hidden">
              <div
                className={`h-full transition-all duration-200 ${
                  campaignError && !runningCampaign ? 'bg-rose-500' : 'bg-emerald-500'
                }`}
                style={{
                  width: `${
                    progress.total > 0
                      ? Math.min(100, Math.round((progress.done / progress.total) * 100))
                      : runningCampaign
                        ? 8
                        : 100
                  }%`
                }}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
              <span className="truncate">{progress.currentLabel || '—'}</span>
              {Object.keys(progress.liveByStrategy).length > 0 && (
                <div className="flex flex-wrap items-center gap-3 tabular-nums text-slate-300">
                  {Object.entries(progress.liveByStrategy).map(([sid, st]) => (
                    <span key={sid}>
                      {sid.split('_')[0]}: {st.correct}/{st.done} ({Math.round((st.correct / Math.max(1, st.done)) * 100)}%)
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Monospace live terminal */}
          <div
            ref={terminalRef}
            className="bg-slate-950 border border-slate-800 rounded-lg p-3 h-56 overflow-y-auto font-mono text-[11px] leading-relaxed space-y-0.5"
          >
            {terminalLines.length === 0 ? (
              <div className="text-slate-500">
                {isIt ? 'In attesa dei primi eventi dal runner...' : 'Waiting for first runner events...'}
              </div>
            ) : (
              terminalLines.map((line) => {
                const color =
                  line.level === 'pass'
                    ? 'text-emerald-300'
                    : line.level === 'fail'
                      ? 'text-amber-300'
                      : line.level === 'error'
                        ? 'text-rose-400'
                        : line.level === 'warn'
                          ? 'text-yellow-300'
                          : 'text-slate-300';
                return (
                  <div key={line.id} className={`whitespace-pre-wrap break-words ${color}`}>
                    <span className="text-slate-500 mr-2">{line.time}</span>
                    <span>{line.text}</span>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Campaign Results Table */}
      {campaignReport && (
        <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <h4 className="text-xs font-semibold text-white">
                {campaignReport.suiteId} · {campaignReport.model} ({campaignReport.backend})
              </h4>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {campaignReport.savedPath && (
                <span className="text-[11px] font-mono text-emerald-400">
                  {isIt ? 'Salvato in' : 'Saved to'}: {campaignReport.savedPath}
                </span>
              )}
              <span className="text-[11px] font-mono text-slate-400">
                oracle={campaignReport.oracleVersion} · split={campaignReport.split}
              </span>
              <button
                type="button"
                onClick={() => downloadReport('json')}
                className="flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-[11px] font-mono text-slate-200 hover:border-emerald-500/50 cursor-pointer"
              >
                <Download className="w-3 h-3" />
                JSON
              </button>
              <button
                type="button"
                onClick={() => downloadReport('md')}
                className="flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-[11px] font-mono text-slate-200 hover:border-emerald-500/50 cursor-pointer"
              >
                <Download className="w-3 h-3" />
                MD
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400 font-mono text-[11px]">
                  <th className="py-2 pr-3">Strategy</th>
                  <th className="py-2 pr-3 text-right">Accuracy</th>
                  <th className="py-2 pr-3 text-right">Base vs Variant</th>
                  <th className="py-2 pr-3 text-right">Mean Latency</th>
                  <th className="py-2 pr-3 text-right">ECPC</th>
                  <th className="py-2 text-right">Repairs</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums text-slate-200">
                {campaignReport.strategies.map((sid) => {
                  const row = campaignReport.summaryByStrategy[sid];
                  if (!row) return null;
                  const baseAcc = row.byVariant.base ? `${Math.round(row.byVariant.base.accuracy * 100)}%` : '—';
                  const altKey = row.byVariant.perturbed ? 'perturbed' : 'isomorphic';
                  const altAcc = row.byVariant[altKey]
                    ? `${Math.round(row.byVariant[altKey].accuracy * 100)}%`
                    : '—';
                  return (
                    <tr key={sid}>
                      <td className="py-2 pr-3 font-sans font-medium text-white">{sid}</td>
                      <td className="py-2 pr-3 text-right">
                        {(row.accuracy * 100).toFixed(1)}% ({row.correct}/{row.n})
                      </td>
                      <td className="py-2 pr-3 text-right">
                        {baseAcc} / {altAcc}
                      </td>
                      <td className="py-2 pr-3 text-right">{row.meanLatencyMs.toFixed(0)} ms</td>
                      <td className="py-2 pr-3 text-right">
                        {row.ecpcJoulesPerCorrect != null ? `${row.ecpcJoulesPerCorrect.toFixed(2)} J/corr` : '—'}
                      </td>
                      <td className="py-2 text-right">{row.repairsTotal}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {campaignReport.pairwiseMcNemar.length > 0 && (
            <div className="text-[11px] font-mono text-slate-300 space-y-1">
              {campaignReport.pairwiseMcNemar.map((m) => (
                <div key={`${m.strategyA}-${m.strategyB}`}>
                  McNemar ({m.strategyA} vs {m.strategyB}): n={m.nPaired}, b={m.aOnlyCorrect}, c={m.bOnlyCorrect}, p=
                  {m.pValueExact.toFixed(4)}
                </div>
              ))}
            </div>
          )}

          <div className="max-h-64 overflow-y-auto border border-slate-800 rounded-lg divide-y divide-slate-800/70">
            {campaignReport.runs.map((r, idx) => (
              <div
                key={`${r.strategyId}-${r.taskId}-${idx}`}
                className="px-3 py-2 text-[11px] flex items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2 min-w-0">
                  {r.verdict.overall_correct ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : (
                    <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                  )}
                  <span className="font-mono text-slate-200 truncate">
                    {r.strategyId} · {r.taskId}
                  </span>
                </div>
                <div className="font-mono tabular-nums text-slate-400 shrink-0">
                  {r.verdict.failure_category} · {r.latencyMs.toFixed(0)}ms
                  {r.energyJoules != null ? ` · ${r.energyJoules.toFixed(1)}J` : ''}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
