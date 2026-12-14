import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Play,
  RefreshCw,
  Square,
  Trash2,
  Upload
} from 'lucide-react';
import {
  BenchmarkResult,
  CarbonGridRegion,
  HardwareProfile,
  Language,
  OllamaModelInfo,
  OllamaServerConfig,
  QuantizationLevel,
  TestSchemaSuite
} from '../types';
import { OllamaService } from '../services/ollamaService';
import {
  evaluateTaskOutcomeAsync,
  filterUiQualityReasons,
  getQualityDisplayDescriptor,
  normalizeRawQualityStatus
} from '../utils/energyCalculator';
import { SensorCalibrationNotice } from './SensorCalibrationNotice';
import { GoogleDriveExporter, DriveExportArtifact } from './GoogleDriveExporter';
import { ExecutionTerminal, type TerminalLogEntry } from './ExecutionTerminal';
import {
  buildMultiEnvThesisReportClient,
  CampaignEnvironmentProfile,
  CampaignPhaseBreakdown,
  CampaignPhaseProfile,
  CampaignRunRecord,
  computeAmortizedEnergyJ,
  ENVIRONMENT_META,
  exportCampaignRunsCsvClient,
  exportPhaseSegmentsCsvClient,
  exportThesisHtmlClient,
  exportThesisLatexClient,
  exportThesisMarkdownClient,
  generateColabPythonLauncher,
  generateLinuxLiveBashLauncher,
  generateWindowsPowerShellLauncher,
  getEnvironmentLabel,
  inferCampaignEnvironment,
  LoadedThesisCampaign,
  parseLoadedCampaignPayload,
  ThesisCampaignConfig
} from '../utils/thesisCampaign';

interface ThesisCampaignStudioProps {
  lang: Language;
  serverConfig: OllamaServerConfig;
  selectedHardware: HardwareProfile;
  selectedQuant: QuantizationLevel;
  selectedRegion: CarbonGridRegion;
  testSuites: TestSchemaSuite[];
  isStartingBridge?: boolean;
  isStartingOllama?: boolean;
  onAutoConnectBridge?: () => Promise<{ ok: boolean; error?: string }>;
  onAutoConnectOllama?: () => Promise<{ ok: boolean; error?: string; suggestion?: string }>;
  onRefreshConnection: () => void;
  onSaveResult: (res: BenchmarkResult) => void;
}

type StudioStage = 'preflight' | 'protocol' | 'collect' | 'report';

interface ServerCampaignEntry {
  fileId: string;
  fileName: string;
  source: 'archive' | 'thesis_results';
  environmentProfile: string;
  savedAtUtc: string;
  totalRuns: number;
  phaseProfilesCount: number;
  sizeBytes: number;
}

const PHASE_COLORS: Record<string, string> = {
  cold_load: '#f59e0b',
  warm_up: '#94a3b8',
  prefill: '#06b6d4',
  decode: '#10b981',
  teardown: '#a78bfa',
  unattributed_gap: '#475569'
};

function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function fmtNum(val: number | null | undefined, digits = 3, suffix = ''): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return `${val.toFixed(digits)}${suffix}`;
}

export const ThesisCampaignStudio: React.FC<ThesisCampaignStudioProps> = ({
  lang,
  serverConfig,
  selectedHardware,
  selectedQuant,
  selectedRegion,
  testSuites,
  isStartingBridge = false,
  isStartingOllama = false,
  onAutoConnectBridge,
  onAutoConnectOllama,
  onRefreshConnection,
  onSaveResult
}) => {
  const isIt = lang === 'it';
  const [stage, setStage] = useState<StudioStage>('preflight');
  const [bridgeConnectErr, setBridgeConnectErr] = useState<string | null>(null);
  const [ollamaConnectErr, setOllamaConnectErr] = useState<string | null>(null);

  const handleAutoConnectBridgeClick = async () => {
    if (!onAutoConnectBridge) return;
    setBridgeConnectErr(null);
    const res = await onAutoConnectBridge();
    if (!res.ok) {
      setBridgeConnectErr(
        res.error ||
          (isIt
            ? 'Avvio automatico Sensor Bridge non riuscito.'
            : 'Automatic Sensor Bridge startup failed.')
      );
    }
  };

  const handleAutoConnectOllamaClick = async () => {
    if (!onAutoConnectOllama) return;
    setOllamaConnectErr(null);
    const res = await onAutoConnectOllama();
    if (!res.ok) {
      setOllamaConnectErr(
        [res.error, res.suggestion].filter(Boolean).join(' — ') ||
          (isIt
            ? 'Avvio automatico Ollama non riuscito.'
            : 'Automatic Ollama startup failed.')
      );
    }
  };
  const [config, setConfig] = useState<ThesisCampaignConfig>(() => ({
    environment: 'windows_cpu_emi',
    suite: 'thesis',
    models: [...ENVIRONMENT_META.windows_cpu_emi.recommendedModels],
    replicates: 3,
    warmup: 1,
    baselineMode: 'v2',
    baselineMinDurationS: 3.0,
    baselinePostCooldownS: 5.0,
    cooldownS: 8.0,
    phaseCooldownS: 10.0,
    enablePhases: true,
    teardownTailS: 1.5,
    noThink: true,
    outputDir: ENVIRONMENT_META.windows_cpu_emi.defaultOutputDir,
    ollamaHost: serverConfig.host || 'http://127.0.0.1:11434'
  }));
  const [customModelInput, setCustomModelInput] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Live local runner state
  const [isRunningLive, setIsRunningLive] = useState(false);
  const abortLiveRef = useRef(false);
  const [liveProgress, setLiveProgress] = useState<{
    done: number;
    total: number;
    passed: number;
    failed: number;
    currentLabel: string;
    logs: TerminalLogEntry[];
  }>({ done: 0, total: 0, passed: 0, failed: 0, currentLabel: '', logs: [] });

  const appendLiveLog = (level: TerminalLogEntry['level'], message: string, detail?: string) => {
    const timestamp =
      new Date().toTimeString().split(' ')[0] + '.' + String(Date.now() % 1000).padStart(3, '0');
    setLiveProgress((prev) => ({
      ...prev,
      logs: [
        ...prev.logs.slice(-199),
        { id: Math.random().toString(36).slice(2, 9), timestamp, level, message, detail }
      ]
    }));
  };

  // Report studio state (multi-environment campaigns)
  const [loadedCampaigns, setLoadedCampaigns] = useState<LoadedThesisCampaign[]>([]);
  const [serverArchive, setServerArchive] = useState<ServerCampaignEntry[]>([]);
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [filterEnv, setFilterEnv] = useState<string>('all');
  const [filterBaseline, setFilterBaseline] = useState<string>('all');
  const [amortN, setAmortN] = useState<number>(25);
  const [hoverAmortN, setHoverAmortN] = useState<number | null>(null);
  const [reportSubView, setReportSubView] = useState<
    'summary' | 'crossval' | 'phases' | 'pareto' | 'latex'
  >('summary');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const installedModels = useMemo(
    () => OllamaService.mapInstalledModels(serverConfig.modelDetails || []),
    [serverConfig.modelDetails]
  );
  const installedModelNames = useMemo(
    () => new Set(serverConfig.availableModels || []),
    [serverConfig.availableModels]
  );

  const fetchServerArchive = async () => {
    setArchiveLoading(true);
    try {
      const resp = await fetch('/api/campaigns');
      if (resp.ok) {
        const data = (await resp.json()) as { campaigns?: ServerCampaignEntry[] };
        setServerArchive(Array.isArray(data.campaigns) ? data.campaigns : []);
      }
    } catch {
      // ignore offline archive error
    } finally {
      setArchiveLoading(false);
    }
  };

  useEffect(() => {
    fetchServerArchive();
  }, []);

  const handleSelectEnvironment = (env: CampaignEnvironmentProfile) => {
    const meta = ENVIRONMENT_META[env];
    setConfig((prev) => ({
      ...prev,
      environment: env,
      outputDir: meta.defaultOutputDir,
      models:
        env === 'colab_gpu_nvml' &&
        prev.models.every((m) => ENVIRONMENT_META.windows_cpu_emi.recommendedModels.includes(m))
          ? [...meta.recommendedModels]
          : prev.models
    }));
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  const toggleModel = (modelId: string) => {
    setConfig((prev) => {
      const exists = prev.models.includes(modelId);
      if (exists) {
        if (prev.models.length <= 1) return prev;
        return { ...prev, models: prev.models.filter((m) => m !== modelId) };
      }
      return { ...prev, models: [...prev.models, modelId] };
    });
  };

  const handleAddCustomModel = () => {
    const trimmed = customModelInput.trim();
    if (!trimmed) return;
    if (!config.models.includes(trimmed)) {
      setConfig((prev) => ({ ...prev, models: [...prev.models, trimmed] }));
    }
    setCustomModelInput('');
  };

  const launcherScript = useMemo(() => {
    if (config.environment === 'windows_cpu_emi') {
      return {
        filename: 'run_casualwatt_windows11_emi.ps1',
        language: 'PowerShell (.ps1)',
        code: generateWindowsPowerShellLauncher(config)
      };
    }
    if (config.environment === 'linux_live_cpu_rapl') {
      return {
        filename: 'run_casualwatt_linux_live_rapl.sh',
        language: 'Bash (.sh)',
        code: generateLinuxLiveBashLauncher(config)
      };
    }
    return {
      filename: 'run_casualwatt_colab_t4_nvml.py',
      language: 'Python / Colab Cell (.py)',
      code: generateColabPythonLauncher(config)
    };
  }, [config]);

  const taskCountForSuite = config.suite === 'quick' ? 3 : config.suite === 'thesis' ? 6 : 12;
  const baselineMultiplier = config.baselineMode === 'both' ? 2 : 1;
  const totalEstimatedRuns = config.models.length * taskCountForSuite * config.replicates * baselineMultiplier;
  const estSecondsPerRun =
    (config.baselineMode === 'both' || config.baselineMode === 'v2'
      ? config.baselineMinDurationS * 2 + config.baselinePostCooldownS
      : config.baselineMode === 'v1'
        ? config.baselineMinDurationS
        : 0) +
    config.cooldownS +
    (config.environment === 'colab_gpu_nvml' ? 4 : 14);
  const estMinutes = Math.max(
    1,
    Math.round(
      (totalEstimatedRuns * estSecondsPerRun +
        (config.enablePhases ? config.models.length * (20 + config.teardownTailS) : 0)) /
        60
    )
  );

  // Pre-flight diagnostic checks derived from live serverConfig
  const bridgeCaps = serverConfig.bridgeCapabilities;
  const hasEmiCap = Boolean(
    bridgeCaps &&
      Object.values(bridgeCaps).some(
        (c) => c.available && (String(c.method).toLowerCase().includes('emi') || String(c.domain).includes('cpu'))
      )
  );
  const hasRaplCap = Boolean(
    bridgeCaps &&
      Object.values(bridgeCaps).some((c) => c.available && String(c.method).toLowerCase().includes('rapl'))
  );
  const hasNvmlCap = Boolean(
    bridgeCaps &&
      Object.values(bridgeCaps).some((c) => c.available && String(c.method).toLowerCase().includes('nvml'))
  );
  const missingSelectedModels = useMemo(
    () => config.models.filter((m) => !installedModelNames.has(m)),
    [config.models, installedModelNames]
  );

  // Upload local campaign JSON files (supports thesis_benchmark_*.json and phase2_*.json)
  const handleFileUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploadError(null);
    const added: LoadedThesisCampaign[] = [];
    const errors: string[] = [];
    for (const file of Array.from(files)) {
      try {
        const text = await file.text();
        const parsed = JSON.parse(text) as Record<string, unknown>;
        added.push(parseLoadedCampaignPayload(parsed, file.name, lang));
      } catch (err) {
        errors.push(err instanceof Error ? err.message : `Errore lettura ${file.name}`);
      }
    }
    if (added.length > 0) {
      setLoadedCampaigns((prev) => [...prev, ...added]);
    }
    if (errors.length > 0) {
      setUploadError(errors.join(' | '));
    }
  };

  const handleLoadFromServerArchive = async (entry: ServerCampaignEntry) => {
    setUploadError(null);
    try {
      const resp = await fetch(
        `/api/campaigns/${encodeURIComponent(entry.fileId)}?source=${encodeURIComponent(entry.source)}`
      );
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const parsed = (await resp.json()) as Record<string, unknown>;
      const camp = parseLoadedCampaignPayload(
        parsed,
        entry.fileName,
        lang,
        `srv_${entry.source}_${entry.fileId}`
      );
      if (!camp.saved_at_utc && entry.savedAtUtc) camp.saved_at_utc = entry.savedAtUtc;
      if (!camp.environment_profile && entry.environmentProfile) {
        camp.environment_profile = entry.environmentProfile;
      }
      setLoadedCampaigns((prev) =>
        prev.some((c) => c.id === camp.id) ? prev : [...prev, camp]
      );
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Load failed');
    }
  };

  // Convert frontend BenchmarkResult.phaseBreakdown (camelCase) -> canonical snake_case lossless object
  const serializePhaseBreakdown = (res: BenchmarkResult): CampaignPhaseBreakdown | null => {
    const pb = res.phaseBreakdown;
    if (!pb) return null;
    return {
      schema_version: pb.schemaVersion || 'casualwatt.phase-breakdown/1',
      total_duration_s: pb.totalDurationS,
      total_gross_energy_j: pb.totalGrossEnergyJ,
      total_baseline_energy_j: pb.totalBaselineEnergyJ,
      total_incremental_energy_j: pb.totalIncrementalEnergyJ,
      conservation_verified: pb.conservationVerified,
      conservation_residual_j: pb.conservationResidualJ,
      prefill_j_per_input_token: pb.prefillJPerInputToken,
      decode_j_per_output_token: pb.decodeJPerOutputToken,
      cold_load_energy_j: pb.coldLoadEnergyJ,
      warm_up_energy_j: pb.warmUpEnergyJ,
      prefill_energy_j: pb.prefillEnergyJ,
      decode_energy_j: pb.decodeEnergyJ,
      teardown_energy_j: pb.teardownEnergyJ,
      lifecycle_overhead_j: pb.lifecycleOverheadJ,
      marginal_inference_energy_j: pb.marginalInferenceEnergyJ,
      segments: (pb.segments || []).map((seg) => ({
        phase: seg.phase,
        provenance: seg.provenance,
        duration_s: seg.durationS,
        average_power_w: seg.averagePowerW,
        gross_energy_j: seg.grossEnergyJ,
        baseline_energy_j: seg.baselineEnergyJ,
        incremental_energy_j: seg.incrementalEnergyJ,
        share_of_total_gross_pct: seg.shareOfTotalGrossPct,
        share_of_total_incremental_pct: seg.shareOfTotalIncrementalPct,
        uncertainty_j: seg.uncertaintyJ,
        tokens: seg.tokens,
        joules_per_token: seg.joulesPerToken,
        gross_joules_per_token: seg.grossJoulesPerToken,
        ollama_reported_duration_s: seg.ollamaReportedDurationS,
        min_reliable_duration_s: seg.minReliableDurationS,
        quality: {
          verdict: seg.quality?.verdict,
          raw_status: seg.quality?.rawStatus,
          reasons: seg.quality?.reasons
        }
      }))
    };
  };

  // Live Local Runner executing selected suite against connected Ollama + Sensor Bridge
  const handleStartLiveCampaign = async () => {
    if (isRunningLive) return;
    abortLiveRef.current = false;
    setIsRunningLive(true);

    const activeSuite = testSuites[0];
    const tasks = activeSuite
      ? activeSuite.tasks.slice(0, Math.min(activeSuite.tasks.length, taskCountForSuite))
      : [];
    const protocols: Array<'baseline_v2' | 'baseline_legacy_v1'> =
      config.baselineMode === 'both'
        ? ['baseline_v2', 'baseline_legacy_v1']
        : config.baselineMode === 'v1'
          ? ['baseline_legacy_v1']
          : ['baseline_v2'];
    const totalSteps = config.models.length * tasks.length * config.replicates * protocols.length;
    setLiveProgress({
      done: 0,
      total: totalSteps,
      passed: 0,
      failed: 0,
      currentLabel: isIt ? 'Inizializzazione campagna locale...' : 'Initializing local campaign...',
      logs: []
    });
    appendLiveLog(
      'info',
      `START Campagna locale "${config.environment}" (${totalSteps} run)`,
      `Modelli: ${config.models.join(', ')} · Task: ${tasks.length} · Repliche: ${config.replicates}`
    );

    const collectedRuns: CampaignRunRecord[] = [];
    const collectedPhaseProfiles: CampaignPhaseProfile[] = [];
    let stepDone = 0;
    let passedCount = 0;
    let failedCount = 0;

    try {
      for (const proto of protocols) {
        const protoLabel = proto === 'baseline_v2' ? 'baseline-v2' : 'baseline-legacy-v1';
        for (const modelName of config.models) {
          if (abortLiveRef.current) break;
          const matchedModel: OllamaModelInfo =
            installedModels.find((m) => m.name === modelName || m.id === modelName) || {
              id: `local:${modelName}`,
              name: modelName,
              tag: modelName.includes(':') ? modelName.split(':')[1] : 'latest',
              family: 'Ollama',
              parameterSizeB: 3.0,
              parameterLabel: '3B',
              defaultQuantization: selectedQuant.name,
              memorySizeGB: 2.0,
              contextLength: 8192,
              description: 'Local Ollama target',
              category: 'general',
              isInstalledOnOllama: installedModelNames.has(modelName)
            };

          for (const task of tasks) {
            if (abortLiveRef.current) break;
            for (let rep = 1; rep <= config.replicates; rep++) {
              if (abortLiveRef.current) break;
              const label = `${modelName} · ${task.id} · r${rep}/${config.replicates} · ${protoLabel}`;
              setLiveProgress((prev) => ({ ...prev, currentLabel: `[${stepDone + 1}/${totalSteps}] ${label}` }));
              appendLiveLog('info', `[${String(stepDone + 1).padStart(2, '0')}/${totalSteps}] RUN ${label}`);

              try {
                const res = await OllamaService.runInference({
                  prompt: task.prompt,
                  model: matchedModel,
                  hardware: selectedHardware,
                  quant: selectedQuant,
                  gridRegion: selectedRegion,
                  baselineProtocol: proto,
                  envMode: 'quiet_lab',
                  goal: `CasualWatt Campaign (${config.environment}) ${label}`,
                  host: config.ollamaHost || serverConfig.host,
                  bridgeHost: serverConfig.sensorBridgeHost,
                  forceSimulation: !serverConfig.isConnected,
                  allowCloudSimulatorFallback: false,
                  callbacks: {
                    onToken: () => {},
                    onPowerTick: () => {},
                    onPhaseChange: (newPhase) => {
                      appendLiveLog('phase', `[${modelName} · ${task.id}] Fase → ${newPhase}`);
                    }
                  }
                });

                const outcome = await evaluateTaskOutcomeAsync(res.responseSnippet, task, {
                  sandboxRunner: (p) => OllamaService.evaluateCodeInSandbox(p)
                });
                onSaveResult(res);

                const pbSnake = serializePhaseBreakdown(res);
                const runRec: CampaignRunRecord = {
                  timestamp_utc: res.wallTimeUtc || new Date().toISOString(),
                  environment_profile: config.environment,
                  experiment_phase: protoLabel,
                  baseline_protocol: protoLabel,
                  target_id: `local:${modelName}`,
                  target_type: 'local_ollama',
                  model_name: modelName,
                  prompt_id: task.id,
                  task_class: outcome.taskClass,
                  prompt_category: task.category,
                  replicate: rep,
                  status: 'ok',
                  latency_s: res.totalDurationMs / 1000,
                  load_duration_s:
                    pbSnake?.segments?.find((s) => s.phase === 'cold_load')?.ollama_reported_duration_s ?? 0,
                  prompt_eval_duration_s: res.promptDurationMs ? res.promptDurationMs / 1000 : 0,
                  eval_duration_s: res.evalDurationMs ? res.evalDurationMs / 1000 : 0,
                  ttft_s:
                    res.cloudTiming?.ttftE2eMs != null
                      ? res.cloudTiming.ttftE2eMs / 1000
                      : res.promptDurationMs
                        ? res.promptDurationMs / 1000
                        : null,
                  prompt_tokens: res.promptTokens,
                  completion_tokens: res.completionTokens,
                  energy_method: res.grossEnergy?.method || 'unknown',
                  energy_domain: res.grossEnergy?.domain || 'simulated_physics',
                  gross_energy_j: res.totalJoules ?? null,
                  baseline_power_w: res.baselineEvidence?.baselineWatts ?? null,
                  baseline_pre_cv_pct: res.qualityMetrics?.cvPercent ?? null,
                  baseline_drift_pct: res.qualityMetrics?.driftPercent ?? null,
                  net_or_modelled_energy_j: res.incrementalJoules ?? null,
                  cold_load_energy_j: pbSnake?.cold_load_energy_j ?? null,
                  warm_up_energy_j: pbSnake?.warm_up_energy_j ?? null,
                  prefill_energy_j: pbSnake?.prefill_energy_j ?? null,
                  decode_energy_j: pbSnake?.decode_energy_j ?? null,
                  teardown_energy_j: pbSnake?.teardown_energy_j ?? null,
                  prefill_j_per_input_token: pbSnake?.prefill_j_per_input_token ?? null,
                  decode_j_per_output_token: pbSnake?.decode_j_per_output_token ?? null,
                  lifecycle_overhead_j: pbSnake?.lifecycle_overhead_j ?? null,
                  marginal_inference_energy_j: pbSnake?.marginal_inference_energy_j ?? null,
                  conservation_verified: pbSnake?.conservation_verified ?? null,
                  conservation_residual_j: pbSnake?.conservation_residual_j ?? null,
                  phase_breakdown: pbSnake,
                  uncertainty_j: res.incrementalEnergy?.conservativeBoundJ ?? null,
                  baseline_stability: res.baselineEvidence
                    ? res.baselineEvidence.isStable
                      ? 'stable'
                      : 'unstable'
                    : undefined,
                  energy_notes: res.qualityMetrics?.reasons
                    ? filterUiQualityReasons(res.qualityMetrics.reasons).join('; ')
                    : '',
                  quality_verdict: (res.qualityBadge || 'UNCERTAIN').toLowerCase(),
                  quality_raw_status: res.rawStatus || res.qualityStatus || 'QUALIFIED',
                  auto_correct: outcome.isCorrect,
                  correctness_note: outcome.correctnessVerdict
                };
                collectedRuns.push(runRec);

                if (
                  pbSnake &&
                  rep === 1 &&
                  task.id === tasks[0]?.id &&
                  proto === protocols[0] &&
                  !collectedPhaseProfiles.some((p) => p.model_name === modelName)
                ) {
                  collectedPhaseProfiles.push({
                    recorded_at_utc: runRec.timestamp_utc,
                    environment_profile: config.environment,
                    model_name: modelName,
                    baseline_protocol: protoLabel,
                    prompt_id: task.id,
                    energy_method: runRec.energy_method,
                    energy_domain: runRec.energy_domain,
                    prompt_tokens: res.promptTokens,
                    completion_tokens: res.completionTokens,
                    teardown_tail_s: config.teardownTailS,
                    baseline_power_w: res.baselineEvidence?.baselineWatts ?? null,
                    phase_breakdown: pbSnake
                  });
                }

                stepDone += 1;
                if (outcome.isCorrect === true) {
                  passedCount += 1;
                } else if (
                  outcome.correctnessVerdict === 'incorrect' ||
                  outcome.correctnessVerdict === 'partially_correct'
                ) {
                  failedCount += 1;
                }
                const verdictTag =
                  outcome.isCorrect === true
                    ? 'PASS'
                    : outcome.correctnessVerdict === 'incorrect'
                      ? 'FAIL'
                      : (outcome.correctnessVerdict || 'UNVERIFIED').toUpperCase();
                setLiveProgress((prev) => ({
                  ...prev,
                  done: stepDone,
                  passed: passedCount,
                  failed: failedCount,
                  currentLabel: `${label} → ${verdictTag}`
                }));
                appendLiveLog(
                  outcome.isCorrect === true ? 'success' : outcome.correctnessVerdict === 'incorrect' ? 'error' : 'warn',
                  `[${String(stepDone).padStart(2, '0')}/${totalSteps}] ${verdictTag} · ${label} (${Math.round(res.totalDurationMs)} ms)`,
                  `gross=${fmtNum(runRec.gross_energy_j, 2, 'J')} · net=${fmtNum(runRec.net_or_modelled_energy_j, 2, 'J')} · prefill=${fmtNum(runRec.prefill_energy_j, 2, 'J')} · decode=${fmtNum(runRec.decode_energy_j, 2, 'J')}`
                );
              } catch (err) {
                stepDone += 1;
                failedCount += 1;
                setLiveProgress((prev) => ({
                  ...prev,
                  done: stepDone,
                  passed: passedCount,
                  failed: failedCount,
                  currentLabel: `${label} → ERROR`
                }));
                appendLiveLog(
                  'error',
                  `[${String(stepDone).padStart(2, '0')}/${totalSteps}] ERROR · ${label}`,
                  err instanceof Error ? err.message : 'failed'
                );
              }
              if (config.cooldownS > 0 && !abortLiveRef.current) {
                const isLastTask = task === tasks[tasks.length - 1];
                if (!(isLastTask && rep === config.replicates)) {
                  await new Promise((resolve) => setTimeout(resolve, Math.round(config.cooldownS * 1000)));
                }
              }
            }
          }
        }
      }

      if (collectedRuns.length > 0) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const fileId = `live_${config.environment}_${stamp}`;
        const campaignObj: LoadedThesisCampaign = {
          id: fileId,
          fileName: `${fileId}.json`,
          schema_version: 'casualwatt.thesis-benchmark/2.3',
          saved_at_utc: new Date().toISOString(),
          environment_profile: config.environment,
          metadata: {
            started_at_utc: collectedRuns[0]?.timestamp_utc,
            finished_at_utc: new Date().toISOString(),
            environment_profile: config.environment,
            host: { system: selectedHardware.name, processor: selectedHardware.architecture },
            sensor_probe: {
              primary_available: serverConfig.sensorBridgeConnected,
              primary_method: serverConfig.sensorBridgeProvider || collectedRuns[0]?.energy_method || 'unknown',
              primary_domain: collectedRuns[0]?.energy_domain || 'simulated_physics'
            },
            quiescence_check: {
              quiet_ready: serverConfig.bridgeQuiescence?.quiet_ready
            }
          },
          runs: collectedRuns,
          phase_profiles: collectedPhaseProfiles,
          baseline_comparison: []
        };

        try {
          await fetch('/api/campaigns', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...campaignObj, fileId })
          });
          fetchServerArchive();
        } catch {
          // keep in browser memory even if server write fails
        }

        appendLiveLog(
          'success',
          `COMPLETE Campagna salvata (${collectedRuns.length} run)`,
          `File: ${fileId}.json · PASS: ${passedCount} · FAIL: ${failedCount}`
        );
        setLoadedCampaigns((prev) => [...prev, campaignObj]);
        setStage('report');
      }
    } finally {
      setIsRunningLive(false);
    }
  };

  // Filtered campaigns for report studio
  const report = useMemo(
    () => buildMultiEnvThesisReportClient(loadedCampaigns, lang),
    [loadedCampaigns, lang]
  );

  const filteredSummaries = useMemo(
    () =>
      report.partitionedSummaries.filter((s) => {
        if (filterEnv !== 'all' && s.environmentProfile !== filterEnv) return false;
        if (filterBaseline !== 'all' && s.baselineProtocol !== filterBaseline) return false;
        return true;
      }),
    [report.partitionedSummaries, filterEnv, filterBaseline]
  );

  const filteredPhaseProfiles = useMemo(
    () =>
      report.phaseProfiles.filter((p) => {
        if (filterEnv !== 'all' && p.environment_profile !== filterEnv) return false;
        if (filterBaseline !== 'all' && p.baseline_protocol !== filterBaseline) return false;
        return true;
      }),
    [report.phaseProfiles, filterEnv, filterBaseline]
  );

  const filteredPhaseSegments = useMemo(
    () =>
      report.phaseSegments.filter((s) => {
        if (filterEnv !== 'all' && s.environmentProfile !== filterEnv) return false;
        if (filterBaseline !== 'all' && s.baselineProtocol !== filterBaseline) return false;
        return true;
      }),
    [report.phaseSegments, filterEnv, filterBaseline]
  );

  const latexPreview = useMemo(() => exportThesisLatexClient(report), [report]);

  // Interactive SVG Amortization Curve E_eff(N) for filtered phase profiles
  const amortChartData = useMemo(() => {
    const ns = [1, 2, 5, 10, 20, 35, 50, 75, 100];
    const series = filteredPhaseProfiles
      .map((p, idx) => {
        const bd = p.phase_breakdown;
        const pts = ns
          .map((n) => ({
            n,
            y: computeAmortizedEnergyJ(bd.lifecycle_overhead_j, bd.marginal_inference_energy_j, n)
          }))
          .filter((pt): pt is { n: number; y: number } => pt.y !== null);
        if (pts.length === 0) return null;
        const color =
          p.environment_profile === 'windows_cpu_emi'
            ? '#10b981'
            : p.environment_profile === 'linux_live_cpu_rapl'
              ? '#06b6d4'
              : p.environment_profile === 'colab_gpu_nvml'
                ? '#f59e0b'
                : ['#a78bfa', '#38bdf8', '#fb7185'][idx % 3];
        return {
          key: `${p.environment_profile}_${p.model_name}_${idx}`,
          label: `${p.model_name} (${ENVIRONMENT_META[p.environment_profile as CampaignEnvironmentProfile]?.shortLabel || p.environment_profile})`,
          color,
          overheadJ: bd.lifecycle_overhead_j ?? 0,
          marginalJ: bd.marginal_inference_energy_j ?? 0,
          points: pts
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    const maxY = Math.max(1, ...series.flatMap((s) => s.points.map((pt) => pt.y)));
    return { ns, series, maxY };
  }, [filteredPhaseProfiles]);

  const campaignDriveArtifacts = useMemo<DriveExportArtifact[]>(() => {
    if (loadedCampaigns.length === 0) return [];
    const stamp = new Date().toISOString().slice(0, 10);
    const items: DriveExportArtifact[] = [
      {
        id: 'html',
        label: isIt ? 'Report HTML' : 'HTML Report',
        fileName: `casualwatt_campaign_report_${stamp}.html`,
        mimeType: 'text/html;charset=utf-8',
        description: 'CasualWatt Multi-Environment Campaign Report (HTML)',
        getContent: () => exportThesisHtmlClient(report)
      },
      {
        id: 'markdown',
        label: 'Markdown (.md)',
        fileName: `casualwatt_campaign_report_${stamp}.md`,
        mimeType: 'text/markdown;charset=utf-8',
        description: 'CasualWatt Multi-Environment Campaign Report (Markdown)',
        getContent: () => exportThesisMarkdownClient(report)
      },
      {
        id: 'latex',
        label: 'LaTeX (.tex)',
        fileName: `casualwatt_campaign_tables_${stamp}.tex`,
        mimeType: 'application/x-tex;charset=utf-8',
        description: 'CasualWatt Multi-Environment Booktabs LaTeX Tables',
        getContent: () => latexPreview
      },
      {
        id: 'json',
        label: 'JSON',
        fileName: `casualwatt_campaign_report_${stamp}.json`,
        mimeType: 'application/json;charset=utf-8',
        description: 'CasualWatt Multi-Environment Aggregated Report (JSON)',
        getContent: () => JSON.stringify(report, null, 2)
      },
      {
        id: 'runs_csv',
        label: 'Runs CSV',
        fileName: `casualwatt_campaign_runs_${stamp}.csv`,
        mimeType: 'text/csv;charset=utf-8',
        description: 'CasualWatt Campaign Replicates Canonical CSV',
        getContent: () => exportCampaignRunsCsvClient(loadedCampaigns)
      }
    ];
    if (report.phaseSegments.length > 0) {
      items.push({
        id: 'phases_csv',
        label: `Phases CSV (${report.phaseSegments.length})`,
        fileName: `casualwatt_campaign_phases_${stamp}.csv`,
        mimeType: 'text/csv;charset=utf-8',
        description: 'CasualWatt 5-Phase Breakdown Granular CSV',
        getContent: () => exportPhaseSegmentsCsvClient(report.phaseSegments)
      });
    }
    return items;
  }, [loadedCampaigns, report, latexPreview, isIt]);

  const stages: Array<{ id: StudioStage; index: string; label: string }> = [
    { id: 'preflight', index: '01', label: isIt ? 'Ambiente & Pre-Volo' : 'Environment & Pre-Flight' },
    { id: 'protocol', index: '02', label: isIt ? 'Protocollo Comune' : 'Shared Protocol' },
    { id: 'collect', index: '03', label: isIt ? 'Raccolta & Launcher' : 'Collect & Launchers' },
    {
      id: 'report',
      index: '04',
      label: isIt
        ? `Studio Report (${loadedCampaigns.length})`
        : `Report Studio (${loadedCampaigns.length})`
    }
  ];

  const envMeta = ENVIRONMENT_META[config.environment];

  return (
    <div className="space-y-6">
      {/* Header & Stage Ribbon */}
      <div className="border-b border-slate-800 pb-5 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-mono text-slate-400">
            {isIt
              ? 'Windows 11 CPU EMI · Linux Live USB CPU RAPL · Google Colab GPU T4 NVML'
              : 'Windows 11 CPU EMI · Linux Live USB CPU RAPL · Google Colab GPU T4 NVML'}
          </p>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-100 [text-wrap:balance]">
            {isIt ? 'Campagne Multi-Ambiente & Studio Report' : 'Multi-Environment Campaigns & Report Studio'}
          </h1>
        </div>

        <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 p-1 rounded-lg overflow-x-auto">
          {stages.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setStage(s.id)}
              title={
                s.id === 'preflight'
                  ? isIt ? 'Fase 1: verifica Ollama, sensore hardware Target e quiescenza OS prima della campagna' : 'Stage 1: verify Ollama, hardware sensor, and OS quiescence before running'
                  : s.id === 'protocol'
                    ? isIt ? 'Fase 2: scegli batteria MAEF, repliche, cooldown, finestre baseline e modelli' : 'Stage 2: configure MAEF suite, replicates, cooldowns, baseline windows, and models'
                    : s.id === 'collect'
                      ? isIt ? 'Fase 3: scarica lo script headless consigliato o avvia raccolta live dal browser' : 'Stage 3: download recommended headless launcher script or run live collection'
                      : isIt ? 'Fase 4: carica i JSON multi-ambiente ed esporta tabelle LaTeX, CSV, Markdown e HTML' : 'Stage 4: merge multi-environment JSON campaigns and export LaTeX, CSV, Markdown, and HTML'
              }
              className={`px-3 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                stage === s.id
                  ? 'bg-emerald-500 text-slate-950 font-semibold'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/80'
              }`}
            >
              <span className="font-mono opacity-75 mr-1.5">{s.index}.</span>
              {s.label}
            </button>
          ))}
        </div>
      </div>

      {/* ===================================================================== */}
      {/* STAGE 01: ENVIRONMENT SELECTION & PRE-FLIGHT AUDIT                    */}
      {/* ===================================================================== */}
      {stage === 'preflight' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Column (3-Environment Selector) */}
          <div className="lg:col-span-4 bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-5">
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                {isIt ? '01. Seleziona Ambiente di Raccolta' : '01. Select Collection Environment'}
              </h2>
              <p className="text-xs text-slate-400 mt-1">
                {isIt
                  ? 'Esegui la stessa suite su ciascun ambiente e unisci poi i JSON nello Studio Report.'
                  : 'Run the exact same suite on each environment, then merge the JSONs in the Report Studio.'}
              </p>
            </div>

            <div className="space-y-2.5">
              {(
                ['windows_cpu_emi', 'linux_live_cpu_rapl', 'colab_gpu_nvml'] as CampaignEnvironmentProfile[]
              ).map((envKey) => {
                const m = ENVIRONMENT_META[envKey];
                const active = config.environment === envKey;
                return (
                  <button
                    key={envKey}
                    type="button"
                    onClick={() => handleSelectEnvironment(envKey)}
                    title={isIt ? `Imposta ${m.labelIt} (${m.sensorLabel}) e adatta checklist e launcher` : `Select ${m.labelEn} (${m.sensorLabel}) and adapt checklist/launcher`}
                    className={`w-full text-left p-3.5 rounded-lg border transition-colors cursor-pointer ${
                      active
                        ? 'bg-slate-800/90 border-emerald-500/70 text-slate-100'
                        : 'bg-slate-950/60 border-slate-800 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold">{isIt ? m.labelIt : m.labelEn}</span>
                      <span className="text-xs font-mono text-slate-400">
                        {active ? (isIt ? '● Attivo' : '● Active') : ''}
                      </span>
                    </div>
                    <p className="text-xs font-mono text-slate-400 mt-1">
                      {m.sensorLabel} · {m.domainLabel}
                    </p>
                  </button>
                );
              })}
            </div>

            <div className="pt-3 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onRefreshConnection}
                  title={isIt ? 'Verifica di nuovo Ollama, Sensor Bridge e quiescenza OS' : 'Re-check Ollama daemon, Sensor Bridge, and OS quiescence'}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-700 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${serverConfig.isChecking ? 'animate-spin' : ''}`} />
                  {isIt ? 'Ricontrolla Host' : 'Re-Probe Host'}
                </button>
                {onAutoConnectBridge && !serverConfig.sensorBridgeConnected && config.environment !== 'colab_gpu_nvml' && (
                  <button
                    type="button"
                    disabled={isStartingBridge}
                    onClick={() => void handleAutoConnectBridgeClick()}
                    title={isIt ? 'Avvia o collega automaticamente il CasualWatt Sensor Bridge su porta locale' : 'Start or connect the local CasualWatt Sensor Bridge telemetry service'}
                    className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-teal-500/50 bg-teal-500/15 hover:bg-teal-500/25 text-teal-300 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isStartingBridge ? 'animate-spin' : 'hidden'}`} />
                    {isStartingBridge
                      ? isIt
                        ? 'Avvio Bridge...'
                        : 'Starting Bridge...'
                      : isIt
                        ? 'Connetti Sensor Bridge'
                        : 'Connect Sensor Bridge'}
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setStage('protocol')}
                title={isIt ? 'Passa allo Stadio 02 per impostare suite MAEF, repliche e durata baseline' : 'Proceed to Stage 02 to configure MAEF suite, replicates, and baseline durations'}
                className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isIt ? 'Configura Protocollo →' : 'Configure Protocol →'}
              </button>
            </div>
            {bridgeConnectErr && (
              <p className="text-xs font-mono text-amber-300 bg-amber-950/40 border border-amber-500/30 rounded-lg px-3 py-2">
                {bridgeConnectErr}
              </p>
            )}
          </div>

          {/* Right Stage: Diagnostic Matrix & Environment-Specific Checklist */}
          <div className="lg:col-span-8 space-y-6">
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-5">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-4">
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">
                    {isIt ? 'Audit Pre-Volo in Tempo Reale' : 'Live Pre-Flight Audit'}
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {envMeta.labelIt} · {isIt ? 'Finestra minima fase:' : 'Min phase window:'}{' '}
                    <span className="font-mono text-slate-200">Δt ≥ {envMeta.minPhaseWindowS.toFixed(2)} s</span>
                  </p>
                </div>
                <span className="text-xs font-mono text-slate-400">
                  {serverConfig.host}
                </span>
              </div>

              <div className="divide-y divide-slate-800/80 text-xs">
                {/* Check 1: Ollama Daemon */}
                <div className="py-3 flex items-center justify-between gap-4">
                  <div>
                    <div className="font-medium text-slate-200">
                      {isIt ? 'Demone Ollama Locale' : 'Local Ollama Daemon'}
                    </div>
                    <div className="text-slate-400 font-mono mt-0.5">
                      {serverConfig.isConnected
                        ? `${serverConfig.availableModels.length} modelli rilevati (${serverConfig.version || 'live'})`
                        : config.environment === 'colab_gpu_nvml'
                          ? 'Su Google Colab Ollama viene avviato automaticamente dallo script generato allo stadio 03.'
                          : ollamaConnectErr ||
                            serverConfig.ollamaDiagnostic?.suggestion ||
                            'Non raggiungibile dal browser: clicca Avvia Ollama o usa il launcher headless.'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {!serverConfig.isConnected &&
                      onAutoConnectOllama &&
                      config.environment !== 'colab_gpu_nvml' && (
                        <button
                          type="button"
                          disabled={isStartingOllama}
                          onClick={() => void handleAutoConnectOllamaClick()}
                          className="px-2.5 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs whitespace-nowrap cursor-pointer"
                        >
                          {isStartingOllama
                            ? isIt
                              ? 'Avvio...'
                              : 'Starting...'
                            : isIt
                              ? 'Avvia Ollama'
                              : 'Start Ollama'}
                        </button>
                      )}
                    <span
                      className={`font-mono whitespace-nowrap shrink-0 ${
                        serverConfig.isConnected
                          ? 'text-emerald-400'
                          : config.environment === 'colab_gpu_nvml'
                            ? 'text-cyan-400'
                            : 'text-amber-400'
                      }`}
                    >
                      {serverConfig.isConnected
                        ? '● Nominale'
                        : config.environment === 'colab_gpu_nvml'
                          ? '● Gestito da Colab'
                          : '▲ Offline nel browser'}
                    </span>
                  </div>
                </div>

                {/* Check 2: Physical Sensor Channel */}
                <div className="py-3 flex items-center justify-between gap-4">
                  <div>
                    <div className="font-medium text-slate-200">
                      {isIt ? 'Sensore Energetico Target' : 'Target Energy Sensor'}
                    </div>
                    <div className="text-slate-400 font-mono mt-0.5">
                      {envMeta.sensorLabel}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {!serverConfig.sensorBridgeConnected &&
                      onAutoConnectBridge &&
                      config.environment !== 'colab_gpu_nvml' && (
                        <button
                          type="button"
                          disabled={isStartingBridge}
                          onClick={() => void handleAutoConnectBridgeClick()}
                          className="px-2.5 py-1 rounded-md bg-teal-500 hover:bg-teal-400 disabled:opacity-50 text-slate-950 font-semibold text-xs whitespace-nowrap cursor-pointer"
                        >
                          {isStartingBridge
                            ? isIt
                              ? 'Avvio...'
                              : 'Starting...'
                            : isIt
                              ? 'Connetti ora'
                              : 'Connect now'}
                        </button>
                      )}
                    <span
                      className={`font-mono whitespace-nowrap shrink-0 ${
                        (config.environment === 'windows_cpu_emi' && hasEmiCap) ||
                        (config.environment === 'linux_live_cpu_rapl' && hasRaplCap) ||
                        (config.environment === 'colab_gpu_nvml' && hasNvmlCap)
                          ? 'text-emerald-400'
                          : 'text-amber-400'
                      }`}
                    >
                      {(config.environment === 'windows_cpu_emi' && hasEmiCap) ||
                      (config.environment === 'linux_live_cpu_rapl' && hasRaplCap) ||
                      (config.environment === 'colab_gpu_nvml' && hasNvmlCap)
                        ? '● Rilevato via Bridge'
                        : serverConfig.sensorBridgeConnected
                          ? '▲ Bridge attivo (altro OS/sensore)'
                          : '▲ Verifica via CLI sull’host target'}
                    </span>
                  </div>
                </div>

                {/* Check 3: OS Quiescence */}
                <div className="py-3 flex items-center justify-between gap-4">
                  <div>
                    <div className="font-medium text-slate-200">
                      {isIt ? 'Quiescenza Sistema Operativo' : 'OS Quiescence'}
                    </div>
                    <div className="text-slate-400 font-mono mt-0.5">
                      {serverConfig.bridgeQuiescence
                        ? `AC=${String(serverConfig.bridgeQuiescence.ac_power)} · CPU busy=${fmtNum(serverConfig.bridgeQuiescence.cpu_busy_pct, 1, '%')} · Plan=${serverConfig.bridgeQuiescence.active_power_plan || 'n/a'}`
                        : isIt
                          ? 'Collegare alimentazione AC, chiudere browser/app e usare launcher headless in stadio 03.'
                          : 'Plug in AC power, close background apps, and run headless launcher in stage 03.'}
                    </div>
                  </div>
                  <span
                    className={`font-mono whitespace-nowrap shrink-0 ${
                      serverConfig.bridgeQuiescence?.quiet_ready ? 'text-emerald-400' : 'text-amber-400'
                    }`}
                  >
                    {serverConfig.bridgeQuiescence?.quiet_ready ? '● Quiet Ready' : '▲ Controllo consigliato'}
                  </span>
                </div>

                {/* Check 4: Selected Models */}
                <div className="py-3 flex items-center justify-between gap-4">
                  <div>
                    <div className="font-medium text-slate-200">
                      {isIt ? 'Modelli Selezionati per la Campagna' : 'Selected Campaign Models'}
                    </div>
                    <div className="text-slate-400 font-mono mt-0.5">
                      {config.models.join(' · ')}
                    </div>
                  </div>
                  <span
                    className={`font-mono whitespace-nowrap shrink-0 ${
                      serverConfig.isConnected && missingSelectedModels.length === 0
                        ? 'text-emerald-400'
                        : 'text-slate-300'
                    }`}
                  >
                    {serverConfig.isConnected
                      ? missingSelectedModels.length === 0
                        ? '● Tutti presenti'
                        : `▲ ${missingSelectedModels.length} da scaricare`
                      : `${config.models.length} target`}
                  </span>
                </div>
              </div>
            </div>

            {/* Environment-Specific Operational Playbook */}
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-100">
                {config.environment === 'windows_cpu_emi'
                  ? 'Checklist Operativa — PC Windows 11 (CPU Windows EMI)'
                  : config.environment === 'linux_live_cpu_rapl'
                    ? 'Checklist Operativa — Linux Live USB (Stesso PC, Linux RAPL)'
                    : 'Checklist Operativa — Google Colab GPU NVIDIA T4 (NVML)'}
              </h3>

              {config.environment === 'windows_cpu_emi' && (
                <ul className="space-y-2 text-xs text-slate-300 leading-relaxed">
                  <li>1. Collega il PC alla presa elettrica (AC) e imposta il piano energetico Windows su Prestazioni Elevate / Bilanciato fisso.</li>
                  <li>2. Esegui PowerShell come <span className="font-mono text-slate-100">Amministratore</span> per garantire lettura stabile dei canali IOCTL Windows EMI.</li>
                  <li>3. Chiudi browser e app pesanti prima di avviare lo script <span className="font-mono text-slate-100">.ps1</span> generato allo stadio 03, così da azzerare il bias dell’osservatore.</li>
                </ul>
              )}

              {config.environment === 'linux_live_cpu_rapl' && (
                <ul className="space-y-2 text-xs text-slate-300 leading-relaxed">
                  <li>1. Avvia lo <strong>stesso PC fisico</strong> dalla chiavetta USB Live Linux e monta una partizione/USB persistente per <span className="font-mono text-slate-100">{config.outputDir}</span>, altrimenti i risultati in RAM andranno persi al riavvio.</li>
                  <li>2. Lo script <span className="font-mono text-slate-100">.sh</span> applica automaticamente <span className="font-mono text-slate-100">chmod a+r /sys/class/powercap/intel-rapl*</span> per leggere RAPL senza errori di permessi.</li>
                  <li>3. Usa gli <strong>stessi identici modelli e la stessa suite MAEF</strong> eseguiti su Windows 11: lo Studio Report accoppierà automaticamente i due JSON per la tabella di <strong>Cross-Validazione EMI vs RAPL sullo stesso silicio</strong>.</li>
                </ul>
              )}

              {config.environment === 'colab_gpu_nvml' && (
                <ul className="space-y-2 text-xs text-slate-300 leading-relaxed">
                  <li>1. Seleziona runtime <span className="font-mono text-slate-100">T4 GPU</span> su Google Colab e monta Google Drive se vuoi salvare i file in <span className="font-mono text-slate-100">{config.outputDir}</span>.</li>
                  <li>2. CasualWatt rileva l’assenza di RAPL su Colab e attiva automaticamente <span className="font-mono text-slate-100">NvmlWindowedEnergySource</span> (contatore cumulativo mJ).</li>
                  <li>3. Fasi brevi con <span className="font-mono text-slate-100">Δt &lt; 1.0 s</span> su NVML vengono marcate esplicitamente <span className="font-mono text-amber-400">Estimated / uncertain</span> dal quality gate senza mai nascondere i dati.</li>
                </ul>
              )}

              {serverConfig.isConnected && missingSelectedModels.length > 0 && (
                <div className="pt-3 border-t border-slate-800 flex items-center justify-between gap-3">
                  <code className="text-xs font-mono text-amber-300 truncate">
                    {missingSelectedModels.map((m) => `ollama pull ${m}`).join(' && ')}
                  </code>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy(
                        'pull_cmd',
                        missingSelectedModels.map((m) => `ollama pull ${m}`).join(' && ')
                      )
                    }
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-slate-700 text-xs text-slate-200 hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {copiedId === 'pull_cmd' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedId === 'pull_cmd' ? 'Copiato' : 'Copia Pull'}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* STAGE 02: SHARED PROTOCOL CONFIGURATION                               */}
      {/* ===================================================================== */}
      {stage === 'protocol' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Control Column */}
          <div className="lg:col-span-5 bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-5">
            <h2 className="text-base font-semibold text-slate-100">
              {isIt ? '02. Parametri Protocollo Sperimentale' : '02. Experimental Protocol Parameters'}
            </h2>

            {/* Suite Preset */}
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-300">
                {isIt ? 'Batteria MAEF Clean-Room' : 'MAEF Clean-Room Suite'}
              </label>
              <div className="grid grid-cols-3 gap-1.5 bg-slate-950 p-1 rounded-lg border border-slate-800">
                {(
                  [
                    { id: 'quick', label: 'Quick (3)' },
                    { id: 'thesis', label: 'Standard (6)' },
                    { id: 'cleanroom', label: isIt ? 'Completa (12)' : 'Full (12)' }
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setConfig((prev) => ({ ...prev, suite: item.id }))}
                    title={
                      item.id === 'quick'
                        ? isIt ? 'Suite rapida (3 task rappresentativi) per smoke test o debug' : 'Fast 3-task suite for quick checks and smoke tests'
                        : item.id === 'thesis'
                          ? isIt ? 'Batteria standard consigliata (6 task bilanciati multi-dominio)' : 'Recommended 6-task balanced multi-domain benchmark battery'
                          : isIt ? 'Batteria estesa completa (12 task deterministici clean-room)' : 'Full 12-task deterministic clean-room battery'
                    }
                    className={`py-1.5 px-2 rounded text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      config.suite === item.id
                        ? 'bg-emerald-500 text-slate-950 font-semibold'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Numeric Parameters */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-400 mb-1">Repliche per task</label>
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={config.replicates}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, replicates: Math.max(1, Math.min(10, Number(e.target.value) || 1)) }))
                  }
                  title={isIt ? 'Quante volte ripetere ciascun task per stimare media e intervalli di confidenza' : 'Repetitions per task for statistical mean and confidence bounds'}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono tabular-nums text-slate-100 focus:outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Cooldown tra repliche (s)</label>
                <input
                  type="number"
                  min={0}
                  max={30}
                  step={0.5}
                  value={config.cooldownS}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, cooldownS: Math.max(0, Number(e.target.value) || 0) }))
                  }
                  title={isIt ? 'Pausa termica in secondi tra una replica e la successiva' : 'Thermal cooldown pause in seconds between consecutive replicates'}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono tabular-nums text-slate-100 focus:outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Baseline min (s)</label>
                <input
                  type="number"
                  min={1}
                  max={30}
                  step={0.5}
                  value={config.baselineMinDurationS}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, baselineMinDurationS: Math.max(1, Number(e.target.value) || 3) }))
                  }
                  title={isIt ? 'Durata minima (s) della finestra a riposo pre/post-run per misurare idle e CV' : 'Minimum duration (s) of idle baseline window to measure resting power and CV'}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono tabular-nums text-slate-100 focus:outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Teardown power-tail (s)</label>
                <input
                  type="number"
                  min={0.5}
                  max={10}
                  step={0.5}
                  value={config.teardownTailS}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, teardownTailS: Math.max(0.5, Number(e.target.value) || 1.5) }))
                  }
                  title={isIt ? 'Finestra post-scaricamento modello (keep_alive=0) per catturare l’energia residua (power tail)' : 'Window after model unload (keep_alive=0) to capture residual power tail'}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono tabular-nums text-slate-100 focus:outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Post-cooldown baseline (s)</label>
                <input
                  type="number"
                  min={0}
                  max={30}
                  step={0.5}
                  value={config.baselinePostCooldownS}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      baselinePostCooldownS: Math.max(0, Number(e.target.value) || 0)
                    }))
                  }
                  title={isIt ? 'Attesa prima di misurare la baseline finale post-run per far stabilizzare il silicio' : 'Wait time before capturing post-run baseline to avoid lingering thermal tail'}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono tabular-nums text-slate-100 focus:outline-none focus:border-emerald-500"
                />
              </div>
              {config.baselineMode === 'both' && (
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Cooldown cambio fase (s)</label>
                  <input
                    type="number"
                    min={0}
                    max={60}
                    step={1}
                    value={config.phaseCooldownS}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        phaseCooldownS: Math.max(0, Number(e.target.value) || 0)
                      }))
                    }
                    title={isIt ? 'Pausa aggiuntiva tra blocco v1 legacy e blocco v2 bilanciato nel protocollo duale' : 'Additional cooldown between dual baseline comparison blocks'}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono tabular-nums text-slate-100 focus:outline-none focus:border-emerald-500"
                  />
                </div>
              )}
            </div>

            {/* 5-Phase Toggle & No-Think Toggle */}
            <div className="space-y-2.5 pt-2 border-t border-slate-800">
              <label
                className="flex items-start gap-2.5 cursor-pointer"
                title={isIt ? 'Cattura i 5 stadi completi (Cold-Load, Warm-up, Prefill, Decode, Teardown) e verifica la conservazione telescopica' : 'Capture full 5-phase decomposition and verify telescopic energy conservation'}
              >
                <input
                  type="checkbox"
                  checked={config.enablePhases}
                  onChange={(e) => setConfig((prev) => ({ ...prev, enablePhases: e.target.checked }))}
                  className="mt-0.5 accent-emerald-500"
                />
                <span className="text-xs text-slate-200">
                  <strong>Scomposizione 5-Fasi completa (Lossless)</strong>
                  <span className="block text-slate-400 mt-0.5">
                    Salva cold_load, warm_up, prefill (TTFT stream), decode, teardown (keep_alive=0), residuo telescopico e curva E_eff(N).
                  </span>
                </span>
              </label>

              <label
                className="flex items-start gap-2.5 cursor-pointer"
                title={isIt ? 'Inibisce i blocchi di ragionamento interni <think> sui modelli reasoning per misurare risposte dirette' : 'Suppress <think> reasoning blocks on reasoning models for direct answers'}
              >
                <input
                  type="checkbox"
                  checked={config.noThink}
                  onChange={(e) => setConfig((prev) => ({ ...prev, noThink: e.target.checked }))}
                  className="mt-0.5 accent-emerald-500"
                />
                <span className="text-xs text-slate-200">
                  Disabilita blocchi <code className="font-mono text-slate-300">&lt;think&gt;</code> sui modelli reasoning (<code className="font-mono">--no-think</code>)
                </span>
              </label>
            </div>

            {/* Output Directory */}
            <div>
              <label className="block text-xs text-slate-400 mb-1">
                {config.environment === 'linux_live_cpu_rapl'
                  ? 'Cartella Output Persistente (USB / Partizione)'
                  : 'Cartella Output Risultati'}
              </label>
              <input
                type="text"
                value={config.outputDir}
                onChange={(e) => setConfig((prev) => ({ ...prev, outputDir: e.target.value }))}
                title={isIt ? 'Percorso di destinazione dove lo script headless salverà JSON, CSV e tabelle LaTeX' : 'Target folder where the headless launcher will write JSON, CSV, and LaTeX outputs'}
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-slate-100 focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div className="pt-3 border-t border-slate-800 flex justify-between">
              <button
                type="button"
                onClick={() => setStage('preflight')}
                title={isIt ? 'Torna allo Stadio 01 (verifica ambiente e sensori)' : 'Return to Stage 01 (environment and pre-flight check)'}
                className="px-3 py-2 rounded-lg border border-slate-700 text-xs text-slate-300 hover:bg-slate-800 cursor-pointer"
              >
                ← Pre-Volo
              </button>
              <button
                type="button"
                onClick={() => setStage('collect')}
                title={isIt ? 'Passa allo Stadio 03 per generare gli script headless o avviare la raccolta' : 'Proceed to Stage 03 to generate headless scripts or run live collection'}
                className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold cursor-pointer"
              >
                Genera Launcher / Esegui →
              </button>
            </div>
          </div>

          {/* Right Stage: Model Selection + Lossless Persistence Contract */}
          <div className="lg:col-span-7 space-y-6">
            {/* Target Models */}
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-100">
                  {isIt ? 'Modelli Ollama Target' : 'Target Ollama Models'}
                </h3>
                <span className="text-xs font-mono text-slate-400">
                  {config.models.length} selezionati · {totalEstimatedRuns} run totali · ~{estMinutes} min
                </span>
              </div>

              <div className="flex flex-wrap gap-2">
                {Array.from(
                  new Set([
                    ...envMeta.recommendedModels,
                    ...(serverConfig.availableModels || []),
                    ...config.models
                  ])
                ).map((m) => {
                  const selected = config.models.includes(m);
                  return (
                    <button
                      key={m}
                      type="button"
                      onClick={() => toggleModel(m)}
                      title={isIt ? (selected ? `Rimuovi ${m} dalla campagna` : `Includi ${m} nella campagna`) : (selected ? `Remove ${m} from campaign` : `Include ${m} in campaign`)}
                      className={`px-3 py-1.5 rounded-lg border text-xs font-mono transition-colors cursor-pointer ${
                        selected
                          ? 'bg-emerald-500/15 border-emerald-500 text-emerald-300'
                          : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {selected ? '✓ ' : '+ '}
                      {m}
                    </button>
                  );
                })}
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={customModelInput}
                  onChange={(e) => setCustomModelInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleAddCustomModel()}
                  placeholder="Aggiungi tag Ollama (es. qwen2.5:1.5b-instruct)"
                  className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-slate-100 focus:outline-none focus:border-emerald-500"
                />
                <button
                  type="button"
                  onClick={handleAddCustomModel}
                  title={isIt ? 'Aggiunge il tag Ollama inserito alla lista modelli della campagna' : 'Add custom Ollama tag to the campaign model list'}
                  className="px-3.5 py-2 rounded-lg border border-slate-700 text-xs font-medium text-slate-200 hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Aggiungi
                </button>
              </div>
            </div>

            {/* Lossless Data Contract Verification */}
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-100">
                Garanzia di Salvataggio Integrale (Tutti i Valori + Scomposizione 5-Fasi)
              </h3>
              <p className="text-xs text-slate-400">
                Ogni sessione salva automaticamente tutti i dati su disco senza alcuna perdita di campi:
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs pt-1">
                <div className="p-3 rounded-lg bg-slate-950 border border-slate-800">
                  <div className="font-mono text-emerald-400 font-semibold">thesis_benchmark_*.json</div>
                  <p className="text-slate-400 mt-1">
                    JSON canonico completo: metadati host/ambiente, baseline pre/post, CV%, drift, run completi, <span className="font-mono text-slate-300">phase_profiles[]</span> con tutti i checkpoint raw e <span className="font-mono text-slate-300">phase_breakdown</span> su ogni replica.
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-slate-950 border border-slate-800">
                  <div className="font-mono text-cyan-400 font-semibold">*_phases.csv + *_runs.csv</div>
                  <p className="text-slate-400 mt-1">
                    Doppio CSV: le 11 colonne 5-fasi in <span className="font-mono text-slate-300">runs.csv</span> più la tabella granulare <span className="font-mono text-slate-300">phases.csv</span> (1 riga = 1 segmento di fase con durata, W, J lordi/netti, %, incertezza, J/tok, verdict e residuo telescopico).
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-slate-950 border border-slate-800">
                  <div className="font-mono text-amber-400 font-semibold">*_tables.tex + *_report.md</div>
                  <p className="text-slate-400 mt-1">
                    Tabelle LaTeX <span className="font-mono text-slate-300">booktabs</span> e Markdown pronti per relazioni tecniche e pubblicazioni con Wilson 95% CI, confronto v2 vs v1, cross-validazione EMI vs RAPL e ammortamento E_eff(N).
                  </p>
                </div>
                <div className="p-3 rounded-lg bg-slate-950 border border-slate-800">
                  <div className="font-mono text-slate-200 font-semibold">*_report.html + CSV Express</div>
                  <p className="text-slate-400 mt-1">
                    Report HTML autonomo stampabile e piena parità CSV lato server Express con le 11 colonne 5-fasi preservando la coda di rete V3.2.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* STAGE 03: COLLECTION (3 HEADLESS LAUNCHERS + LIVE LOCAL RUNNER)       */}
      {/* ===================================================================== */}
      {stage === 'collect' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left: Headless Launcher for Selected Environment */}
          <div className="lg:col-span-7 bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  Launcher Headless Quiet-Lab — {envMeta.shortLabel}
                </h2>
                <p className="text-xs text-slate-400 font-mono mt-0.5">
                  {launcherScript.filename} · {launcherScript.language}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleCopy('launcher', launcherScript.code)}
                  title={isIt ? 'Copia negli appunti lo script launcher headless per il terminale' : 'Copy the headless launcher script to clipboard'}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 text-xs font-medium text-slate-200 hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {copiedId === 'launcher' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copiedId === 'launcher' ? 'Copiato' : 'Copia Script'}
                </button>
                <button
                  type="button"
                  onClick={() => downloadTextFile(launcherScript.filename, launcherScript.code)}
                  title={isIt ? `Scarica il file ${launcherScript.filename} pronto da eseguire da terminale` : `Download ${launcherScript.filename} ready for terminal execution`}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Scarica File
                </button>
              </div>
            </div>

            {/* Quick switcher between the 3 environments */}
            <div className="flex items-center gap-1 bg-slate-950 border border-slate-800 p-1 rounded-lg overflow-x-auto">
              {(
                ['windows_cpu_emi', 'linux_live_cpu_rapl', 'colab_gpu_nvml'] as CampaignEnvironmentProfile[]
              ).map((envKey) => (
                <button
                  key={envKey}
                  type="button"
                  onClick={() => handleSelectEnvironment(envKey)}
                  title={isIt ? `Mostra il launcher per ${ENVIRONMENT_META[envKey].labelIt}` : `Switch launcher script to ${ENVIRONMENT_META[envKey].labelEn}`}
                  className={`px-3 py-1.5 rounded text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                    config.environment === envKey
                      ? 'bg-slate-800 text-emerald-300 font-semibold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {ENVIRONMENT_META[envKey].shortLabel}
                </button>
              ))}
            </div>

            <pre className="bg-slate-950 border border-slate-800 rounded-lg p-4 text-xs font-mono text-slate-200 overflow-x-auto max-h-[420px] leading-relaxed">
              {launcherScript.code}
            </pre>

            <div className="pt-2 border-t border-slate-800 text-xs text-slate-400 flex flex-wrap items-center justify-between gap-2">
              <span>
                Per fondere da CLI i 3 JSON di Windows, Linux Live e Colab in un unico pacchetto report:
              </span>
              <code className="font-mono text-cyan-300">
                python -m casualwatt.cli thesis-report win.json linux.json colab.json --output-dir report_final
              </code>
            </div>
          </div>

          {/* Right: Live Local Runner (when on local PC with Ollama + Bridge) */}
          <div className="lg:col-span-5 bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                Esecuzione Live dal Workbench (Opzionale)
              </h3>
              <p className="text-xs text-slate-400 mt-1">
                {config.environment === 'colab_gpu_nvml'
                  ? 'Per Google Colab GPU T4 usa lo script Python qui a sinistra direttamente nella cella Colab, poi carica il JSON nello Studio Report.'
                  : 'Avvia la raccolta direttamente contro Ollama e Sensor Bridge locali. Per misure riproducibili ad alta precisione resta preferibile il launcher headless a sinistra.'}
              </p>
            </div>

            <div className="p-3 rounded-lg bg-slate-950 border border-slate-800 space-y-1.5 text-xs font-mono">
              <div className="flex justify-between">
                <span className="text-slate-400">Ambiente:</span>
                <span className="text-slate-100">{envMeta.shortLabel}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">Ollama:</span>
                <div className="flex items-center gap-2">
                  {!serverConfig.isConnected &&
                    onAutoConnectOllama &&
                    config.environment !== 'colab_gpu_nvml' && (
                      <button
                        type="button"
                        disabled={isStartingOllama}
                        onClick={() => void handleAutoConnectOllamaClick()}
                        className="px-2 py-0.5 rounded bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-sans font-semibold text-[11px] cursor-pointer"
                      >
                        {isStartingOllama ? (isIt ? 'Avvio...' : 'Starting...') : isIt ? 'Avvia' : 'Start'}
                      </button>
                    )}
                  <span className={serverConfig.isConnected ? 'text-emerald-400' : 'text-amber-400'}>
                    {serverConfig.isConnected ? '● Connesso' : '▲ Modalità Simulatore'}
                  </span>
                </div>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">Sensor Bridge:</span>
                <div className="flex items-center gap-2">
                  {!serverConfig.sensorBridgeConnected &&
                    onAutoConnectBridge &&
                    config.environment !== 'colab_gpu_nvml' && (
                      <button
                        type="button"
                        disabled={isStartingBridge}
                        onClick={() => void handleAutoConnectBridgeClick()}
                        className="px-2 py-0.5 rounded bg-teal-500 hover:bg-teal-400 disabled:opacity-50 text-slate-950 font-sans font-semibold text-[11px] cursor-pointer"
                      >
                        {isStartingBridge ? (isIt ? 'Avvio...' : 'Starting...') : isIt ? 'Connetti' : 'Connect'}
                      </button>
                    )}
                  <span className={serverConfig.sensorBridgeConnected ? 'text-emerald-400' : 'text-amber-400'}>
                    {serverConfig.sensorBridgeConnected
                      ? `● ${serverConfig.sensorBridgeProvider || 'Live'}`
                      : '▲ Non connesso'}
                  </span>
                </div>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Run pianificati:</span>
                <span className="text-slate-100 tabular-nums">{totalEstimatedRuns}</span>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {!isRunningLive ? (
                <button
                  type="button"
                  onClick={handleStartLiveCampaign}
                  disabled={config.environment === 'colab_gpu_nvml'}
                  title={isIt ? 'Esegue la suite configurata direttamente dal browser usando Ollama e Bridge locali' : 'Run configured suite directly from browser against local Ollama & Bridge'}
                  className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 disabled:cursor-not-allowed text-slate-950 text-xs font-semibold transition-colors cursor-pointer"
                >
                  <Play className="w-4 h-4" />
                  Avvia Raccolta Live
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    abortLiveRef.current = true;
                  }}
                  title={isIt ? 'Interrompe dopo il task corrente e salva le repliche già raccolte' : 'Stop after current task and keep already collected replicates'}
                  className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-rose-500 hover:bg-rose-400 text-white text-xs font-semibold transition-colors cursor-pointer"
                >
                  <Square className="w-4 h-4" />
                  Arresta (Salva Parziali)
                </button>
              )}

              <button
                type="button"
                onClick={() => setStage('report')}
                title={isIt ? 'Apri lo Studio Report per unire i JSON ed esportare HTML, Markdown, LaTeX e CSV' : 'Open Report Studio to merge JSON campaigns and export HTML, Markdown, LaTeX, and CSV'}
                className="px-3.5 py-2.5 rounded-lg border border-slate-700 text-xs font-medium text-slate-200 hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Vai al Report →
              </button>
            </div>

            <div className="pt-2 border-t border-slate-800">
              <ExecutionTerminal
                title="casualwatt-campaign ~ raccolta campagna tesi live"
                logs={liveProgress.logs}
                isRunning={isRunningLive}
                progress={
                  isRunningLive || liveProgress.total > 0
                    ? {
                        done: liveProgress.done,
                        total: liveProgress.total,
                        label: liveProgress.currentLabel,
                        passed: liveProgress.passed,
                        failed: liveProgress.failed
                      }
                    : null
                }
                onClear={() => {
                  if (!isRunningLive) {
                    setLiveProgress({
                      done: 0,
                      total: 0,
                      passed: 0,
                      failed: 0,
                      currentLabel: '',
                      logs: []
                    });
                  } else {
                    setLiveProgress((prev) => ({ ...prev, logs: [] }));
                  }
                }}
                maxHeight="max-h-56"
              />
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* STAGE 04: MULTI-ENVIRONMENT REPORT STUDIO                             */}
      {/* ===================================================================== */}
      {stage === 'report' && (
        <div className="space-y-6">
          <SensorCalibrationNotice lang={lang} />

          <GoogleDriveExporter
            lang={lang}
            artifacts={campaignDriveArtifacts}
            contextLabel={loadedCampaigns.length > 0 ? `${loadedCampaigns.length} ${isIt ? 'campagne' : 'campaigns'}` : undefined}
            emptyMessage={
              isIt
                ? 'Carica almeno una campagna JSON qui sotto per generare ed esportare il report multi-ambiente nel tuo Google Drive.'
                : 'Load at least one campaign JSON below to generate and export the multi-environment report to your Google Drive.'
            }
            className=""
          />

          {/* Top Loader & Export Strip */}
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  {isIt ? 'Studio Report Multi-Ambiente' : 'Multi-Environment Report Studio'}
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  {isIt
                    ? 'Carica insieme i file JSON di Windows 11 (EMI), Linux Live USB (RAPL) e Google Colab (T4 NVML) per generare relazioni HTML/Markdown/LaTeX, cross-validazione e decomposizione 5-fasi.'
                    : 'Merge campaign JSON files from Windows 11 (EMI), Linux Live USB (RAPL), and Google Colab (T4 NVML) to generate HTML/Markdown/LaTeX reports, cross-validation, and 5-phase breakdowns.'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    void handleFileUpload(e.target.files);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  title={isIt ? 'Seleziona uno o più file JSON di campagna dal computer per fonderli nel report' : 'Upload one or more campaign JSON files to merge them into the report'}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {isIt ? 'Carica JSON Campagne' : 'Upload Campaign JSONs'}
                </button>
                <button
                  type="button"
                  onClick={fetchServerArchive}
                  title={isIt ? 'Aggiorna la lista dei file campagna trovati nella cartella locale del server' : 'Refresh list of campaign JSON files discovered on disk'}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-700 text-xs text-slate-200 hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${archiveLoading ? 'animate-spin' : ''}`} />
                  Aggiorna Archivio
                </button>
              </div>
            </div>

            {uploadError && (
              <div className="p-3 rounded-lg border border-rose-500/40 bg-rose-950/30 text-xs text-rose-300 font-mono">
                ✖ {uploadError}
              </div>
            )}

            {/* Loaded Campaigns List */}
            {loadedCampaigns.length > 0 && (
              <div className="divide-y divide-slate-800/80 border-t border-slate-800 pt-2">
                {loadedCampaigns.map((c) => {
                  const envP = inferCampaignEnvironment(c);
                  return (
                    <div key={c.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="font-mono text-slate-100 truncate">{c.fileName}</span>
                        <span className="text-slate-500">·</span>
                        <span className="text-emerald-400 font-medium">{getEnvironmentLabel(envP, lang)}</span>
                        <span className="text-slate-500">·</span>
                        <span className="font-mono text-slate-400 tabular-nums">
                          {c.runs.length} run · {c.phase_profiles.length} profili 5-fasi
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setLoadedCampaigns((prev) => prev.filter((x) => x.id !== c.id))}
                        className="p-1.5 text-slate-400 hover:text-rose-400 transition-colors cursor-pointer"
                        title="Rimuovi campagna"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Server Archive Picker */}
            {serverArchive.length > 0 && (
              <div className="border-t border-slate-800 pt-3 space-y-2">
                <div className="flex items-center gap-1.5 text-xs text-slate-400">
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span>Archivio locale rilevato su disco ({serverArchive.length} file):</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {serverArchive.slice(0, 12).map((entry) => (
                    <button
                      key={`${entry.source}_${entry.fileId}`}
                      type="button"
                      onClick={() => handleLoadFromServerArchive(entry)}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-800 bg-slate-950 hover:border-emerald-500/60 text-xs font-mono text-slate-300 hover:text-white transition-colors cursor-pointer"
                    >
                      + {entry.fileName} ({entry.totalRuns} run)
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {loadedCampaigns.length === 0 ? (
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-10 text-center space-y-3">
              <p className="text-sm font-medium text-slate-200">
                {isIt ? 'Nessuna campagna caricata nello Studio Report' : 'No campaigns loaded in Report Studio'}
              </p>
              <p className="text-xs text-slate-400 max-w-xl mx-auto">
                Genera ed esegui gli script allo Stadio 03 su Windows 11 (EMI), Linux Live USB (RAPL) e Google Colab (T4 NVML), oppure carica uno o più file JSON grezzi di campagna (es. <code className="font-mono text-slate-300">thesis_benchmark_*.json</code> o <code className="font-mono text-slate-300">phase2_*.json</code>, non <code className="font-mono text-slate-400">*_report.json</code>) dal pulsante qui sopra.
              </p>
            </div>
          ) : (
            <>
              {/* KPI Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
                  <div className="text-xs text-slate-400">Ambienti Uniti</div>
                  <div className="mt-1 flex items-baseline gap-1.5">
                    <span className="text-2xl font-mono font-semibold tabular-nums text-slate-100">
                      {report.environments.length}
                    </span>
                    <span className="text-xs font-mono text-slate-400">campagne</span>
                  </div>
                </div>
                <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
                  <div className="text-xs text-slate-400">Repliche Totali</div>
                  <div className="mt-1 flex items-baseline gap-1.5">
                    <span className="text-2xl font-mono font-semibold tabular-nums text-slate-100">
                      {report.totalRuns}
                    </span>
                    <span className="text-xs font-mono text-slate-400">run</span>
                  </div>
                </div>
                <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
                  <div className="text-xs text-slate-400">Segmenti 5-Fasi Salvati</div>
                  <div className="mt-1 flex items-baseline gap-1.5">
                    <span className="text-2xl font-mono font-semibold tabular-nums text-cyan-400">
                      {report.totalPhaseSegments}
                    </span>
                    <span className="text-xs font-mono text-slate-400">segmenti</span>
                  </div>
                </div>
                <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
                  <div className="text-xs text-slate-400">Conservazione Telescopica</div>
                  <div className="mt-1 text-sm font-mono font-semibold">
                    {report.allConservationVerified === true ? (
                      <span className="text-emerald-400">● Verificata (Δ ≤ 1e-6 J)</span>
                    ) : report.allConservationVerified === false ? (
                      <span className="text-amber-400">▲ Verifica residui</span>
                    ) : (
                      <span className="text-slate-400">n/a (nessuna fase)</span>
                    )}
                  </div>
                </div>
              </div>

              {/* Filters + Export Toolbar */}
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1 bg-slate-950 border border-slate-800 p-1 rounded-lg">
                    {(
                      [
                        { id: 'summary', label: 'Sintesi Domini' },
                        { id: 'crossval', label: `EMI vs RAPL (${report.emiVsRaplCrossValidation.length})` },
                        { id: 'phases', label: `5-Fasi & E_eff(N) (${filteredPhaseSegments.length})` },
                        { id: 'pareto', label: 'Pareto Partizionato' },
                        { id: 'latex', label: 'Anteprima LaTeX' }
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setReportSubView(tab.id)}
                        title={
                          tab.id === 'summary'
                            ? isIt ? 'Panoramica metriche per dominio (CPU/GPU/Cloud) senza mescolare unità diverse' : 'Domain-separated overview tables'
                            : tab.id === 'crossval'
                              ? isIt ? 'Confronto diretto sullo stesso hardware tra Windows 11 EMI e Linux RAPL' : 'Cross-validation table comparing Windows EMI vs Linux RAPL on identical tasks'
                              : tab.id === 'phases'
                                ? isIt ? 'Breakdown lossless delle 5 fasi e curva di ammortamento energetico E_eff(N)' : 'Lossless 5-phase breakdown and amortized E_eff(N) curve'
                                : tab.id === 'pareto'
                                  ? isIt ? 'Frontiera di Pareto partizionata per accuratezza vs energia' : 'Partitioned accuracy vs energy Pareto frontier'
                                  : isIt ? 'Anteprima e copia del codice LaTeX booktabs pronto per report e pubblicazioni' : 'Preview booktabs LaTeX tables ready for reports and papers'
                        }
                        className={`px-3 py-1.5 rounded text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                          reportSubView === tab.id
                            ? 'bg-emerald-500 text-slate-950 font-semibold'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  <select
                    value={filterEnv}
                    onChange={(e) => setFilterEnv(e.target.value)}
                    title={isIt ? 'Filtra le tabelle per ambiente di esecuzione (Windows EMI, Linux RAPL o Colab NVML)' : 'Filter report tables by collection environment'}
                    className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200"
                  >
                    <option value="all">Tutti gli ambienti</option>
                    <option value="windows_cpu_emi">Windows 11 EMI</option>
                    <option value="linux_live_cpu_rapl">Linux Live RAPL</option>
                    <option value="colab_gpu_nvml">Colab T4 NVML</option>
                  </select>

                  <select
                    value={filterBaseline}
                    onChange={(e) => setFilterBaseline(e.target.value)}
                    title={isIt ? 'Filtra per protocollo di baseline applicato (Bilanciata v2 vs Legacy v1)' : 'Filter runs by baseline protocol (Balanced v2 vs Legacy v1)'}
                    className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200"
                  >
                    <option value="all">Tutte le baseline</option>
                    <option value="baseline-v2">Baseline Bilanciata</option>
                    <option value="baseline-legacy-v1">Legacy v1 (CLI)</option>
                  </select>
                </div>

                {/* One-click lossless exports */}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      downloadTextFile('casualwatt_campaign_tables.tex', latexPreview, 'application/x-tex;charset=utf-8')
                    }
                    title={isIt ? 'Scarica le tabelle LaTeX booktabs pronte per report e pubblicazioni' : 'Download booktabs LaTeX tables for reports and papers'}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <FileCode2 className="w-3.5 h-3.5" />
                    LaTeX (.tex)
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadTextFile(
                        'casualwatt_campaign_report.md',
                        exportThesisMarkdownClient(report),
                        'text/markdown;charset=utf-8'
                      )
                    }
                    title={isIt ? 'Scarica il riepilogo completo multi-ambiente in formato Markdown' : 'Download multi-environment summary report in Markdown'}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 text-xs text-slate-200 hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    Markdown
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadTextFile(
                        'casualwatt_campaign_report.html',
                        exportThesisHtmlClient(report),
                        'text/html;charset=utf-8'
                      )
                    }
                    title={isIt ? 'Scarica report HTML autonomo formattato per visualizzazione e stampa PDF' : 'Download standalone formatted HTML report'}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 text-xs text-slate-200 hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    HTML
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadTextFile(
                        'casualwatt_campaign_runs.csv',
                        exportCampaignRunsCsvClient(loadedCampaigns),
                        'text/csv;charset=utf-8'
                      )
                    }
                    title={isIt ? 'Scarica tutte le repliche unite in CSV canonico (include 11 colonne 5-fasi)' : 'Download all merged replicates as canonical CSV (includes 5-phase columns)'}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 text-xs text-slate-200 hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    Runs CSV
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadTextFile(
                        'casualwatt_campaign_phases.csv',
                        exportPhaseSegmentsCsvClient(report.phaseSegments),
                        'text/csv;charset=utf-8'
                      )
                    }
                    title={isIt ? 'Scarica il CSV granulare per segmento di fase (cold_load, warm_up, prefill, decode, teardown)' : 'Download granular per-phase segment CSV'}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-cyan-500/50 text-xs text-cyan-300 hover:bg-cyan-950/40 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    Phases CSV ({report.phaseSegments.length})
                  </button>
                </div>
              </div>

              {/* SUBVIEW 1: PARTITIONED SUMMARY */}
              {reportSubView === 'summary' && (
                <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-950 border-b border-slate-800 text-slate-400">
                        <tr>
                          <th className="px-4 py-3 font-medium">Ambiente / Dominio</th>
                          <th className="px-4 py-3 font-medium">Modello</th>
                          <th className="px-4 py-3 font-medium">Baseline</th>
                          <th className="px-4 py-3 font-medium text-right">Acc. % (Wilson 95%)</th>
                          <th className="px-4 py-3 font-medium text-right">Lat. (s)</th>
                          <th className="px-4 py-3 font-medium text-right">Gross (J)</th>
                          <th className="px-4 py-3 font-medium text-right">Net (J) ± u</th>
                          <th className="px-4 py-3 font-medium text-right">Prefill / Decode (J)</th>
                          <th className="px-4 py-3 font-medium text-right">ECPC (J)</th>
                          <th className="px-4 py-3 font-medium text-right">Stabili (%)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/80 font-mono tabular-nums">
                        {filteredSummaries.map((row, idx) => (
                          <tr key={idx} className="hover:bg-slate-800/40">
                            <td className="px-4 py-3 font-sans">
                              <div className="text-slate-100 font-medium">{row.environmentLabel}</div>
                              <div className="text-[11px] font-mono text-slate-400">
                                {row.energyMethod} · {row.energyDomain}
                              </div>
                            </td>
                            <td className="px-4 py-3 text-slate-200">{row.modelName}</td>
                            <td className="px-4 py-3 text-slate-400">
                              {row.baselineProtocol === 'baseline-v2'
                                ? 'Baseline Bilanciata'
                                : row.baselineProtocol}
                            </td>
                            <td className="px-4 py-3 text-right text-slate-100">
                              {row.accuracyPct !== null
                                ? `${fmtNum(row.accuracyPct, 1)}% [${fmtNum(row.wilsonLowPct, 1)}, ${fmtNum(row.wilsonHighPct, 1)}]`
                                : '—'}
                            </td>
                            <td className="px-4 py-3 text-right text-slate-300">{fmtNum(row.latencyMeanS, 2)}</td>
                            <td className="px-4 py-3 text-right text-slate-300">{fmtNum(row.grossEnergyMeanJ, 3)}</td>
                            <td className="px-4 py-3 text-right text-emerald-300">
                              {fmtNum(row.netEnergyMeanJ, 3)}
                              {row.uncertaintyMeanJ !== null ? ` ± ${fmtNum(row.uncertaintyMeanJ, 3)}` : ''}
                            </td>
                            <td className="px-4 py-3 text-right text-cyan-300">
                              {fmtNum(row.prefillEnergyMeanJ, 2)} / {fmtNum(row.decodeEnergyMeanJ, 2)}
                            </td>
                            <td className="px-4 py-3 text-right text-slate-100">{fmtNum(row.ecpcJ, 3)}</td>
                            <td className="px-4 py-3 text-right text-slate-300">{fmtNum(row.validRatePct, 1, '%')}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* SUBVIEW 2: SAME-SILICON CROSS-VALIDATION (EMI vs RAPL) */}
              {reportSubView === 'crossval' && (
                <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-100">
                      Cross-Validazione Stesso Silicio: Windows 11 (EMI) vs Linux Live USB (RAPL)
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Accoppiamento automatico su modello e protocollo baseline per quantificare coerenza di potenza idle, energia incrementale e drift tra i due OS sullo stesso PC.
                    </p>
                  </div>

                  {report.emiVsRaplCrossValidation.length === 0 ? (
                    <div className="p-6 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-400">
                      Carica sia un JSON raccolto su <strong className="text-slate-200">Windows 11 (EMI)</strong> sia un JSON raccolto su <strong className="text-slate-200">Linux Live USB (RAPL)</strong> con almeno un modello in comune per visualizzare il confronto accoppiato.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-slate-950 border-b border-slate-800 text-slate-400">
                          <tr>
                            <th className="px-4 py-3 font-medium">Modello</th>
                            <th className="px-4 py-3 font-medium">Baseline</th>
                            <th className="px-4 py-3 font-medium text-right">P_base EMI (W)</th>
                            <th className="px-4 py-3 font-medium text-right">P_base RAPL (W)</th>
                            <th className="px-4 py-3 font-medium text-right">Δ P_base</th>
                            <th className="px-4 py-3 font-medium text-right">E_inc EMI (J)</th>
                            <th className="px-4 py-3 font-medium text-right">E_inc RAPL (J)</th>
                            <th className="px-4 py-3 font-medium text-right">Δ E_inc</th>
                            <th className="px-4 py-3 font-medium text-right">Drift EMI / RAPL</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/80 font-mono tabular-nums">
                          {report.emiVsRaplCrossValidation.map((row, i) => (
                            <tr key={i} className="hover:bg-slate-800/40">
                              <td className="px-4 py-3 text-slate-100">{row.modelName}</td>
                              <td className="px-4 py-3 text-slate-400">
                                {row.baselineProtocol === 'baseline-v2'
                                  ? 'Baseline Bilanciata'
                                  : row.baselineProtocol}
                              </td>
                              <td className="px-4 py-3 text-right text-emerald-300">{fmtNum(row.emiBaselineW, 2)}</td>
                              <td className="px-4 py-3 text-right text-cyan-300">{fmtNum(row.raplBaselineW, 2)}</td>
                              <td className="px-4 py-3 text-right text-slate-200">{fmtNum(row.baselineDeltaPct, 2, '%')}</td>
                              <td className="px-4 py-3 text-right text-emerald-300">{fmtNum(row.emiNetJ, 3)}</td>
                              <td className="px-4 py-3 text-right text-cyan-300">{fmtNum(row.raplNetJ, 3)}</td>
                              <td className="px-4 py-3 text-right text-amber-300">{fmtNum(row.netDeltaPct, 2, '%')}</td>
                              <td className="px-4 py-3 text-right text-slate-300">
                                {fmtNum(row.emiDriftPct, 2, '%')} / {fmtNum(row.raplDriftPct, 2, '%')}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {/* SUBVIEW 3: LOSSLESS 5-PHASE DECOMPOSITION & AMORTIZATION CURVE E_eff(N) */}
              {reportSubView === 'phases' && (
                <div className="space-y-6">
                  {/* Interactive Amortization SVG Chart */}
                  {amortChartData.series.length > 0 && (
                    <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div>
                          <h3 className="text-sm font-semibold text-slate-100">
                            Curva di Ammortamento Ciclo di Vita: E_eff(N) = E_marg + (E_cold + E_teardown) / N
                          </h3>
                          <p className="text-xs text-slate-400 mt-0.5">
                            Confronto dell’overhead di caricamento su N richieste consecutive (escluso warm_up).
                          </p>
                        </div>
                        <div className="flex items-center gap-3 text-xs font-mono">
                          <span className="text-slate-400">N = {hoverAmortN ?? amortN}</span>
                          <input
                            type="range"
                            min={1}
                            max={100}
                            value={amortN}
                            onChange={(e) => setAmortN(Number(e.target.value))}
                            className="w-32 accent-emerald-500"
                          />
                        </div>
                      </div>

                      <div className="relative bg-slate-950 border border-slate-800 rounded-lg p-3">
                        <svg
                          viewBox="0 0 760 250"
                          className="w-full h-60 cursor-crosshair select-none"
                          onMouseMove={(e) => {
                            const rect = e.currentTarget.getBoundingClientRect();
                            const relX = (e.clientX - rect.left) / rect.width;
                            const nVal = Math.max(1, Math.min(100, Math.round(((relX * 760 - 58) / 672) * 99 + 1)));
                            setHoverAmortN(nVal);
                          }}
                          onMouseLeave={() => setHoverAmortN(null)}
                        >
                          {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                            const y = 210 - frac * 180;
                            return (
                              <g key={frac}>
                                <line x1={58} y1={y} x2={730} y2={y} stroke="#1e293b" strokeWidth={1} />
                                <text x={50} y={y + 4} textAnchor="end" className="fill-slate-500 text-[10px] font-mono">
                                  {(amortChartData.maxY * frac).toFixed(1)}
                                </text>
                              </g>
                            );
                          })}

                          {amortChartData.series.map((s) => {
                            const d = s.points
                              .map((pt, idx) => {
                                const x = 58 + ((pt.n - 1) / 99) * 672;
                                const y = 210 - (pt.y / amortChartData.maxY) * 180;
                                return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
                              })
                              .join(' ');
                            return (
                              <path
                                key={s.key}
                                d={d}
                                fill="none"
                                stroke={s.color}
                                strokeWidth={2}
                              />
                            );
                          })}

                          {/* Active crosshair */}
                          {(() => {
                            const activeN = hoverAmortN ?? amortN;
                            const cx = 58 + ((activeN - 1) / 99) * 672;
                            return (
                              <g>
                                <line x1={cx} y1={24} x2={cx} y2={210} stroke="#64748b" strokeDasharray="3 3" strokeWidth={1} />
                                {amortChartData.series.map((s) => {
                                  const val = computeAmortizedEnergyJ(s.overheadJ, s.marginalJ, activeN);
                                  if (val === null) return null;
                                  const cy = 210 - (val / amortChartData.maxY) * 180;
                                  return <circle key={s.key} cx={cx} cy={cy} r={3.5} fill={s.color} />;
                                })}
                              </g>
                            );
                          })()}

                          {[1, 25, 50, 75, 100].map((tick) => {
                            const x = 58 + ((tick - 1) / 99) * 672;
                            return (
                              <text key={tick} x={x} y={232} textAnchor="middle" className="fill-slate-400 text-[10px] font-mono">
                                N={tick}
                              </text>
                            );
                          })}
                        </svg>

                        {/* Legend + Live Readout at active N */}
                        <div className="mt-2 pt-2 border-t border-slate-800 flex flex-wrap gap-4 text-xs font-mono">
                          {amortChartData.series.map((s) => {
                            const activeN = hoverAmortN ?? amortN;
                            const val = computeAmortizedEnergyJ(s.overheadJ, s.marginalJ, activeN);
                            return (
                              <div key={s.key} className="flex items-center gap-2">
                                <span className="inline-block w-3 h-0.5" style={{ backgroundColor: s.color }} />
                                <span className="text-slate-300">{s.label}:</span>
                                <span className="text-slate-100 tabular-nums">{fmtNum(val, 3, ' J')}</span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Full Lossless Segment Audit Table */}
                  <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
                    <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
                      <h3 className="text-sm font-semibold text-slate-100">
                        Tabella Integrale Segmenti 5-Fasi ({filteredPhaseSegments.length} record salvati)
                      </h3>
                      <span className="text-xs font-mono text-slate-400">
                        cold_load · warm_up · prefill · decode · teardown
                      </span>
                    </div>
                    {filteredPhaseSegments.length === 0 ? (
                      <div className="p-6 text-xs text-slate-400">
                        Nessun segmento di fase presente nei JSON caricati. Esegui la campagna con <code className="font-mono text-slate-200">--enable-phases</code>.
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs text-left">
                          <thead className="bg-slate-950 border-b border-slate-800 text-slate-400">
                            <tr>
                              <th className="px-3 py-2.5 font-medium">Ambiente / Modello</th>
                              <th className="px-3 py-2.5 font-medium">Sorgente</th>
                              <th className="px-3 py-2.5 font-medium">Fase</th>
                              <th className="px-3 py-2.5 font-medium text-right">Durata (s)</th>
                              <th className="px-3 py-2.5 font-medium text-right">Potenza (W)</th>
                              <th className="px-3 py-2.5 font-medium text-right">Gross (J)</th>
                              <th className="px-3 py-2.5 font-medium text-right">Net (J)</th>
                              <th className="px-3 py-2.5 font-medium text-right">Quota %</th>
                              <th className="px-3 py-2.5 font-medium text-right">J/tok</th>
                              <th className="px-3 py-2.5 font-medium text-right">Residuo Δ (J)</th>
                              <th className="px-3 py-2.5 font-medium">Quality Gate</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/80 font-mono tabular-nums">
                            {filteredPhaseSegments.slice(0, 150).map((seg, i) => (
                              <tr key={i} className="hover:bg-slate-800/40">
                                <td className="px-3 py-2.5">
                                  <div className="text-slate-100">{seg.modelName}</div>
                                  <div className="text-[11px] text-slate-400">{seg.environmentProfile}</div>
                                </td>
                                <td className="px-3 py-2.5 text-slate-400">
                                  {seg.sourceType === 'phase_profile' ? 'lifecycle_probe' : `${seg.promptId} r${seg.replicate}`}
                                </td>
                                <td className="px-3 py-2.5">
                                  <span style={{ color: PHASE_COLORS[seg.phase] || '#cbd5e1' }}>
                                    {seg.phase}
                                  </span>
                                </td>
                                <td className="px-3 py-2.5 text-right text-slate-300">{fmtNum(seg.durationS, 3)}</td>
                                <td className="px-3 py-2.5 text-right text-slate-300">{fmtNum(seg.averagePowerW, 2)}</td>
                                <td className="px-3 py-2.5 text-right text-slate-300">{fmtNum(seg.grossEnergyJ, 3)}</td>
                                <td className="px-3 py-2.5 text-right text-emerald-300">{fmtNum(seg.incrementalEnergyJ, 3)}</td>
                                <td className="px-3 py-2.5 text-right text-slate-300">{fmtNum(seg.shareIncPct ?? seg.shareGrossPct, 1, '%')}</td>
                                <td className="px-3 py-2.5 text-right text-cyan-300">{fmtNum(seg.joulesPerToken, 5)}</td>
                                <td className="px-3 py-2.5 text-right text-slate-400">
                                  {seg.conservationResidualJ !== null ? seg.conservationResidualJ.toExponential(1) : '—'}
                                </td>
                                <td className="px-3 py-2.5">
                                  {(() => {
                                    const segRaw = seg.qualityRawStatus || seg.qualityVerdict;
                                    if (!segRaw) {
                                      return <span className="text-slate-400">—</span>;
                                    }
                                    const desc = getQualityDisplayDescriptor(normalizeRawQualityStatus(segRaw), lang, {
                                      provenance: seg.provenance ?? null
                                    });
                                    return (
                                      <span className="inline-flex flex-col leading-tight">
                                        <span className={`${desc.textClass} whitespace-nowrap`}>
                                          {desc.qualityLabel}
                                        </span>
                                        <span className="text-[10px] text-slate-400 whitespace-nowrap">
                                          {desc.provenanceLabel}
                                        </span>
                                      </span>
                                    );
                                  })()}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* SUBVIEW 4: DOMAIN-PARTITIONED PARETO FRONTIERS */}
              {reportSubView === 'pareto' && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  {report.paretoByPartition.length === 0 ? (
                    <div className="lg:col-span-2 bg-slate-900 border border-slate-800 rounded-xl p-6 text-xs text-slate-400">
                      Nessun candidato con accuratezza verificabile ed ECPC &gt; 0 nei dati caricati.
                    </div>
                  ) : (
                    report.paretoByPartition.map((part) => {
                      const maxEcpc = Math.max(1, ...part.candidates.map((c) => c.ecpcJ)) * 1.15;
                      const frontierPts = part.candidates
                        .filter((c) => c.isParetoOptimal)
                        .sort((a, b) => a.ecpcJ - b.ecpcJ);
                      const pathD = frontierPts
                        .map((c, idx) => {
                          const x = 54 + (c.ecpcJ / maxEcpc) * 380;
                          const y = 195 - (c.accuracyPct / 100) * 165;
                          return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
                        })
                        .join(' ');
                      return (
                        <div key={part.partitionId} className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-3">
                          <div>
                            <h3 className="text-sm font-semibold text-slate-100">{part.environmentLabel}</h3>
                            <p className="text-xs font-mono text-slate-400">
                              {part.energyMethod} · {part.energyDomain} ·{' '}
                              {part.baselineProtocol === 'baseline-v2'
                                ? 'Baseline Bilanciata'
                                : part.baselineProtocol}
                            </p>
                          </div>

                          <svg viewBox="0 0 460 225" className="w-full h-56 bg-slate-950 border border-slate-800 rounded-lg">
                            {[0, 25, 50, 75, 100].map((acc) => {
                              const y = 195 - (acc / 100) * 165;
                              return (
                                <g key={acc}>
                                  <line x1={54} y1={y} x2={434} y2={y} stroke="#1e293b" strokeWidth={1} />
                                  <text x={46} y={y + 4} textAnchor="end" className="fill-slate-500 text-[10px] font-mono">
                                    {acc}%
                                  </text>
                                </g>
                              );
                            })}
                            {frontierPts.length > 1 && (
                              <path d={pathD} fill="none" stroke="#10b981" strokeWidth={1.8} strokeDasharray="4 2" />
                            )}
                            {part.candidates.map((c) => {
                              const x = 54 + (c.ecpcJ / maxEcpc) * 380;
                              const y = 195 - (c.accuracyPct / 100) * 165;
                              const yLo =
                                c.wilsonLowPct !== null ? 195 - (c.wilsonLowPct / 100) * 165 : y;
                              const yHi =
                                c.wilsonHighPct !== null ? 195 - (c.wilsonHighPct / 100) * 165 : y;
                              return (
                                <g key={c.targetId}>
                                  <line x1={x} y1={yHi} x2={x} y2={yLo} stroke="#475569" strokeWidth={1.2} />
                                  <circle
                                    cx={x}
                                    cy={y}
                                    r={c.isParetoOptimal ? 5 : 4}
                                    fill={c.isParetoOptimal ? '#10b981' : '#64748b'}
                                  />
                                  <text
                                    x={x + 7}
                                    y={y + 3}
                                    className="fill-slate-200 text-[10px] font-mono"
                                  >
                                    {c.modelName.slice(0, 18)}
                                  </text>
                                </g>
                              );
                            })}
                            <text x={244} y={216} textAnchor="middle" className="fill-slate-400 text-[10px] font-mono">
                              ECPC (J / risposta corretta) — inferiore è migliore
                            </text>
                          </svg>
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {/* SUBVIEW 5: LATEX PREVIEW */}
              {reportSubView === 'latex' && (
                <div className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-100">
                        {isIt ? 'Codice LaTeX Pronto per Report e Pubblicazioni (booktabs)' : 'Publication-Ready LaTeX Code (booktabs)'}
                      </h3>
                      <p className="text-xs text-slate-400">
                        Include riepilogo multi-ambiente, cross-validazione EMI vs RAPL e decomposizione completa 5-fasi.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopy('latex_copy', latexPreview)}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold cursor-pointer"
                    >
                      {copiedId === 'latex_copy' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedId === 'latex_copy' ? 'Copiato' : 'Copia LaTeX'}
                    </button>
                  </div>
                  <pre className="bg-slate-950 border border-slate-800 rounded-lg p-4 text-xs font-mono text-slate-200 overflow-x-auto max-h-[480px] leading-relaxed">
                    {latexPreview}
                  </pre>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};
