import React, { useState, useMemo, useEffect } from 'react';
import {
  Play,
  Square,
  Zap,
  Gauge,
  Flame,
  Leaf,
  Cpu,
  HardDrive,
  Smartphone,
  Car,
  Droplets,
  Lightbulb,
  Copy,
  Check,
  ChevronDown,
  ChevronUp,
  Sparkles,
  ShieldCheck,
  Activity,
  AlertTriangle,
  Cloud,
  Wifi,
  Save,
  FileBarChart2,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Plus,
  RefreshCcw,
  SlidersHorizontal,
  Info,
  RotateCcw
} from 'lucide-react';
import {
  OllamaModelInfo,
  HardwareProfile,
  HostHardwareDetection,
  QuantizationLevel,
  CarbonGridRegion,
  BenchmarkResult,
  Language,
  OllamaServerConfig,
  BaselineProtocolId,
  ExecutionEnvironmentMode,
  ExecutionTarget,
  CloudProviderInfo,
  RawQualityStatus,
  SchemaValidationMode,
  TestTaskItem,
  NetworkProfileId
} from '../types';
import { CLOUD_MODELS, ECOLOGITS_SIMULATION_MODELS } from '../data/models';
import { QUANTIZATION_LEVELS, resolveQuantForModel } from '../data/quantization';
import { CARBON_GRID_REGIONS } from '../data/carbonIntensity';
import {
  calculateModelMemoryGB,
  estimateTokenSpeed,
  calculatePowerDrawWatts,
  exportCanonicalRunsToCsv,
  evaluateTaskValidation,
  evaluateTaskOutcome,
  computeEcpcMetrics,
  filterUiQualityReasons,
  GATE_THRESHOLD_CEILINGS,
  getQualityDisplayDescriptor,
  resolveEffectiveRunQualityStatus,
  resolvePresetGateThresholds,
  DEFAULT_NETWORK_PROFILE_ID,
  VERIFIED_NETWORK_PROFILES
} from '../utils/energyCalculator';
import { OllamaService } from '../services/ollamaService';
import { TRANSLATIONS } from '../data/translations';
import { ExecutionTerminal, TerminalLogEntry, type TerminalProgressState } from './ExecutionTerminal';
import { ExecutionModeAdvisory } from './ExecutionModeAdvisory';
import { CloudEnvStatusPanel } from './CloudEnvStatusPanel';
import { PhaseBreakdownPanel } from './PhaseBreakdownPanel';

interface LiveTestBenchProps {
  lang: Language;
  serverConfig: OllamaServerConfig;
  onSaveResult: (result: BenchmarkResult) => void;
  onOpenResultsViewer: () => void;
  selectedHardware: HardwareProfile;
  hostHardware?: HostHardwareDetection | null;
  onRedetectHardware?: () => void;
  onRefreshModels?: () => void;
  selectedModel: OllamaModelInfo;
  setSelectedModel: (m: OllamaModelInfo) => void;
  selectedQuant: QuantizationLevel;
  setSelectedQuant: (q: QuantizationLevel) => void;
  selectedRegion: CarbonGridRegion;
  setSelectedRegion: (r: CarbonGridRegion) => void;
  cloudProviders?: CloudProviderInfo[];
  isCheckingCloudProviders?: boolean;
  onRefreshCloudProviders?: () => void;
  onNavigateToComparator?: () => void;
}

interface SamplePromptSpec {
  label: string;
  labelIt: string;
  prompt: string;
  validationMode: SchemaValidationMode;
  expectedRuleValue: string;
  groundTruthReference?: string;
}

const SAMPLE_PROMPTS: SamplePromptSpec[] = [
  {
    label: 'Reasoning Logic',
    labelIt: 'Logica & Ragionamento',
    prompt: 'Solve step-by-step: A farmer has 17 sheep. All but 9 run away. How many sheep does the farmer have left, and why?',
    validationMode: 'regex',
    expectedRuleValue: '(?:9\\s+sheep\\s+left|nine\\s+sheep\\s+left|(?:has|have|left|answer|rimangono)\\D{0,18}\\b9\\b(?!\\s*run))',
    groundTruthReference: '9'
  },
  {
    label: 'Python Algorithm',
    labelIt: 'Algoritmo Python',
    prompt: 'Write an optimized Python function that calculates prime factors of an integer with O(sqrt(n)) time complexity and type hints.',
    validationMode: 'regex',
    expectedRuleValue: '(def\\s+\\w+|return\\s)',
    groundTruthReference: ''
  },
  {
    label: 'Green AI & Watts',
    labelIt: 'Green AI & Energia',
    prompt: 'Explain why autoregressive LLM decoding is bottlenecked by GPU memory bandwidth rather than raw TFLOPS, and how quantization saves energy.',
    validationMode: 'regex',
    expectedRuleValue: '(bandwidth|quantiz|memory)',
    groundTruthReference: ''
  },
  {
    label: 'Strict JSON',
    labelIt: 'JSON Strutturato',
    prompt: 'Respond with valid JSON only, containing keys: cpu, gpu, tdp_watts, memory_bandwidth_gbs for a desktop workstation.',
    validationMode: 'json_keys',
    expectedRuleValue: 'cpu, gpu, tdp_watts, memory_bandwidth_gbs',
    groundTruthReference: ''
  }
];

export const LiveTestBench: React.FC<LiveTestBenchProps> = ({
  lang,
  serverConfig,
  onSaveResult,
  onOpenResultsViewer,
  selectedHardware,
  hostHardware,
  onRedetectHardware,
  onRefreshModels,
  selectedModel,
  setSelectedModel,
  selectedQuant,
  setSelectedQuant,
  selectedRegion,
  setSelectedRegion,
  cloudProviders: cloudProvidersProp,
  isCheckingCloudProviders: isCheckingCloudProvidersProp,
  onRefreshCloudProviders,
  onNavigateToComparator
}) => {
  useEffect(() => {
    const q = resolveQuantForModel(selectedModel);
    setSelectedQuant(q);
  }, [selectedModel, setSelectedQuant]);

  const [terminalLogs, setTerminalLogs] = useState<TerminalLogEntry[]>([]);
  const [benchProgress, setBenchProgress] = useState<TerminalProgressState | null>(null);
  const addLog = (level: TerminalLogEntry['level'], message: string, detail?: string) => {
    const timestamp = new Date().toTimeString().split(' ')[0] + '.' + String(Date.now() % 1000).padStart(3, '0');
    setTerminalLogs(prev => [...prev, { id: Math.random().toString(36).slice(2, 9), timestamp, level, message, detail }]);
  };

  const t = TRANSLATIONS[lang];

  const [executionTarget, setExecutionTarget] = useState<ExecutionTarget>(
    selectedModel.isCloud ? 'cloud_model' : 'local_ollama'
  );
  const [localCloudProviders, setLocalCloudProviders] = useState<CloudProviderInfo[]>([]);
  const [localCheckingCloudProviders, setLocalCheckingCloudProviders] = useState(false);

  const cloudProviders = cloudProvidersProp ?? localCloudProviders;
  const isCheckingCloudProviders = isCheckingCloudProvidersProp ?? localCheckingCloudProviders;
  const refreshCloudProviders = onRefreshCloudProviders ?? (() => {
    setLocalCheckingCloudProviders(true);
    return OllamaService.getCloudProviders()
      .then(setLocalCloudProviders)
      .finally(() => setLocalCheckingCloudProviders(false));
  });

  const [promptText, setPromptText] = useState(SAMPLE_PROMPTS[0].prompt);
  const [validationMode, setValidationMode] = useState<SchemaValidationMode>(SAMPLE_PROMPTS[0].validationMode);
  const [expectedRuleValue, setExpectedRuleValue] = useState(SAMPLE_PROMPTS[0].expectedRuleValue);
  const [groundTruthReference, setGroundTruthReference] = useState(SAMPLE_PROMPTS[0].groundTruthReference || '');
  const [isRunning, setIsRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [phase, setPhase] = useState<
    'idle' | 'baseline_pre' | 'cold_load' | 'warmup' | 'prefilling' | 'decoding' | 'teardown' | 'baseline_post' | 'completed'
  >('idle');
  const currentPhaseRef = React.useRef<string>('idle');

  const baselineProtocol: BaselineProtocolId = 'baseline_v2';
  const [envMode, setEnvMode] = useState<ExecutionEnvironmentMode>('quiet_lab');
  const [gateMaxCvPercent, setGateMaxCvPercent] = useState<number>(10);
  const [gateMaxDriftPercent, setGateMaxDriftPercent] = useState<number>(15);
  const [showGatePanel, setShowGatePanel] = useState<boolean>(false);
  const [isColdStart, setIsColdStart] = useState<boolean>(true);
  const [includeWarmup, setIncludeWarmup] = useState<boolean>(false);
  const [includeTeardown, setIncludeTeardown] = useState<boolean>(false);
  const [teardownPowerTailS, setTeardownPowerTailS] = useState<number>(2.0);
  const [networkProfileId, setNetworkProfileId] = useState<NetworkProfileId>(DEFAULT_NETWORK_PROFILE_ID);
  const [customNetworkJPerByte, setCustomNetworkJPerByte] = useState<string>('');
  const [customNetworkCitation, setCustomNetworkCitation] = useState<string>('');
  const [powerModelBaseloadW, setPowerModelBaseloadW] = useState<string>('');
  const [powerModelDynamicWPerMbps, setPowerModelDynamicWPerMbps] = useState<string>('0');
  const [powerModelScopeNote, setPowerModelScopeNote] = useState<string>('');

  const [currentWatts, setCurrentWatts] = useState<number>(selectedHardware.idleWatts);
  const [tokensCount, setTokensCount] = useState<number>(0);
  const [streamedText, setStreamedText] = useState<string>('');
  const [powerPoints, setPowerPoints] = useState<{ timestamp: number; watts: number; tokens: number; phase?: string }[]>([]);
  const [lastResult, setLastResult] = useState<BenchmarkResult | null>(null);
  const [copied, setCopied] = useState(false);
  const [savedFileMsg, setSavedFileMsg] = useState<string | null>(null);
  const [showThinking, setShowThinking] = useState(true);

  useEffect(() => {
    if (!cloudProvidersProp) {
      OllamaService.getCloudProviders().then(setLocalCloudProviders);
    }
  }, [cloudProvidersProp]);

  useEffect(() => {
    setCurrentWatts(selectedHardware.idleWatts);
  }, [selectedHardware.idleWatts]);

  const installedModels = useMemo(
    () => OllamaService.mapInstalledModels(serverConfig.modelDetails || []),
    [serverConfig.modelDetails]
  );

  const configuredProviderIds = useMemo(
    () => new Set(cloudProviders.filter(p => p.configured).map(p => p.id)),
    [cloudProviders]
  );

  const configuredLiveCloudModels = useMemo(
    () =>
      CLOUD_MODELS.filter(
        m => m.cloudCapability !== 'video_impacts' && Boolean(m.cloudProviderId && configuredProviderIds.has(m.cloudProviderId))
      ),
    [configuredProviderIds]
  );

  const ecoLogitsTextSimModels = useMemo(
    () => ECOLOGITS_SIMULATION_MODELS.filter(m => m.cloudCapability !== 'video_impacts'),
    []
  );

  const ecoLogitsVideoSimModels = useMemo(
    () => ECOLOGITS_SIMULATION_MODELS.filter(m => m.cloudCapability === 'video_impacts'),
    []
  );

  const cloudSelectablePool = useMemo(
    () => [...configuredLiveCloudModels, ...ECOLOGITS_SIMULATION_MODELS],
    [configuredLiveCloudModels]
  );

  useEffect(() => {
    if (executionTarget !== 'cloud_model') return;
    if (!selectedModel.isCloud) {
      const next = configuredLiveCloudModels[0] || ecoLogitsTextSimModels[0];
      if (next) setSelectedModel(next);
      return;
    }
    if (
      cloudProviders.length > 0 &&
      !selectedModel.isEcoLogitsSimulation &&
      selectedModel.cloudProviderId &&
      !configuredProviderIds.has(selectedModel.cloudProviderId)
    ) {
      const next = configuredLiveCloudModels[0] || ecoLogitsTextSimModels[0];
      if (next) setSelectedModel(next);
    }
  }, [executionTarget, selectedModel, cloudProviders.length, configuredProviderIds, configuredLiveCloudModels, ecoLogitsTextSimModels, setSelectedModel]);

  const handleSwitchTarget = (nextTarget: ExecutionTarget) => {
    setExecutionTarget(nextTarget);
    setRunError(null);
    if (nextTarget === 'cloud_model' && !selectedModel.isCloud) {
      const next = configuredLiveCloudModels[0] || ecoLogitsTextSimModels[0];
      if (next) setSelectedModel(next);
    } else if (nextTarget === 'local_ollama' && selectedModel.isCloud) {
      if (installedModels.length > 0) {
        setSelectedModel(installedModels[0]);
      } else {
        setSelectedModel({
          id: 'local:none',
          name: 'Nessun modello Ollama rilevato',
          tag: 'none',
          family: 'Ollama',
          parameterSizeB: 7.0,
          parameterLabel: '—',
          defaultQuantization: 'Q4_K_M',
          memorySizeGB: 0,
          contextLength: 32768,
          description: 'Avvia Ollama con OLLAMA_ORIGINS="*"',
          category: 'general',
          isInstalledOnOllama: false
        });
      }
    }
  };

  const activeCloudProvider = useMemo(() => {
    if (!selectedModel.isCloud) return null;
    return cloudProviders.find((p) => p.id === selectedModel.cloudProviderId) || null;
  }, [selectedModel, cloudProviders]);

  const activeGate = useMemo(
    () =>
      resolvePresetGateThresholds(envMode, {
        validMaxCvPercent: gateMaxCvPercent,
        validMaxDriftPercent: gateMaxDriftPercent
      }),
    [envMode, gateMaxCvPercent, gateMaxDriftPercent]
  );

  const handleEnvModeChange = (nextMode: ExecutionEnvironmentMode) => {
    setEnvMode(nextMode);
    const preset = resolvePresetGateThresholds(nextMode);
    setGateMaxCvPercent(preset.validMaxCvPercent);
    setGateMaxDriftPercent(preset.validMaxDriftPercent);
  };

  const applyGatePreset = (targetMode: ExecutionEnvironmentMode) => {
    setEnvMode(targetMode);
    const preset = resolvePresetGateThresholds(targetMode);
    setGateMaxCvPercent(preset.validMaxCvPercent);
    setGateMaxDriftPercent(preset.validMaxDriftPercent);
  };

  const modelVramGB = calculateModelMemoryGB(selectedModel, selectedQuant);
  const speeds = estimateTokenSpeed(selectedModel, selectedHardware, selectedQuant, envMode);
  const expectedPrefillWatts = calculatePowerDrawWatts(selectedHardware, 'prefill', selectedModel, selectedQuant, envMode);
  const expectedDecodeWatts = calculatePowerDrawWatts(selectedHardware, 'decode', selectedModel, selectedQuant, envMode);

  const getPowerColor = (w: number) => {
    if (w < 40) return 'text-emerald-400 bg-emerald-950/70 border-emerald-500/30';
    if (w < 150) return 'text-teal-300 bg-teal-950/70 border-teal-500/30';
    if (w < 300) return 'text-amber-400 bg-amber-950/70 border-amber-500/30';
    return 'text-rose-400 bg-rose-950/70 border-rose-500/30';
  };

  const getRawStatusClass = (status: RawQualityStatus) => {
    switch (status) {
      case 'VALID':
        return 'bg-emerald-950 text-emerald-300 border-emerald-700/60';
      case 'QUALIFIED':
        return 'bg-teal-950 text-teal-300 border-teal-700/60';
      case 'INCONCLUSIVE':
        return 'bg-amber-950 text-amber-300 border-amber-700/60';
      default:
        return 'bg-rose-950 text-rose-300 border-rose-700/60';
    }
  };

  const handleStartBenchmark = async () => {
    if (isRunning) return;
    if (executionTarget === 'local_ollama' && (!selectedModel.isInstalledOnOllama || selectedModel.id === 'local:none')) {
      setRunError(
        lang === 'it'
          ? 'Nessun modello locale rilevato su Ollama. Avvia Ollama con OLLAMA_ORIGINS="*" oppure passa a Modello Cloud.'
          : 'No installed local Ollama model detected. Start Ollama with OLLAMA_ORIGINS="*" or switch to Cloud Model.'
      );
      return;
    }

    setIsRunning(true);
    setRunError(null);
    setSavedFileMsg(null);
    setPhase(executionTarget === 'cloud_model' ? 'prefilling' : 'baseline_pre');
    setStreamedText('');
    setTokensCount(0);
    setPowerPoints([{ timestamp: 0, watts: selectedHardware.idleWatts, tokens: 0 }]);
    setLastResult(null);
    setBenchProgress({
      done: 0,
      total: 5,
      label: lang === 'it' ? `Avvio test su ${selectedModel.name}...` : `Starting benchmark on ${selectedModel.name}...`,
      indeterminate: true
    });

    addLog('info', `Avvio inferenza su modello: ${selectedModel.name}`, `Target: ${executionTarget}, Hardware: ${selectedHardware.name}, Quant: ${selectedQuant.name}`);

    const parsedCustomJPerByte =
      networkProfileId === 'custom_explicit' ? Number(customNetworkJPerByte) : undefined;
    if (
      executionTarget === 'cloud_model' &&
      networkProfileId === 'custom_explicit' &&
      (customNetworkJPerByte.trim() === '' ||
        parsedCustomJPerByte === undefined ||
        !Number.isFinite(parsedCustomJPerByte) ||
        parsedCustomJPerByte < 0)
    ) {
      setRunError(
        lang === 'it'
          ? 'Inserisci un coefficiente J/byte valido (finito e ≥ 0) per il profilo rete personalizzato.'
          : 'Enter a valid finite non-negative J/byte coefficient for the custom network profile.'
      );
      setIsRunning(false);
      return;
    }

    const parsedBaseloadW =
      networkProfileId === 'mytton_2024_power_model' ? Number(powerModelBaseloadW) : undefined;
    const parsedDynamicWPerMbps =
      networkProfileId === 'mytton_2024_power_model'
        ? powerModelDynamicWPerMbps.trim() === ''
          ? 0
          : Number(powerModelDynamicWPerMbps)
        : undefined;
    if (
      executionTarget === 'cloud_model' &&
      networkProfileId === 'mytton_2024_power_model' &&
      (powerModelBaseloadW.trim() === '' ||
        parsedBaseloadW === undefined ||
        !Number.isFinite(parsedBaseloadW) ||
        parsedBaseloadW < 0 ||
        parsedDynamicWPerMbps === undefined ||
        !Number.isFinite(parsedDynamicWPerMbps) ||
        parsedDynamicWPerMbps < 0)
    ) {
      setRunError(
        lang === 'it'
          ? 'Inserisci parametri validi (finiti e ≥ 0) per P_b [W] e P_u [W/Mbps] nel Power Model 2024.'
          : 'Enter valid finite non-negative P_b [W] and P_u [W/Mbps] values for the 2024 Power Model.'
      );
      setIsRunning(false);
      return;
    }

    try {
      const result = await OllamaService.runInference({
        prompt: promptText,
        model: selectedModel,
        hardware: selectedHardware,
        quant: selectedQuant,
        gridRegion: selectedRegion,
        baselineProtocol,
        envMode,
        safetyMode: 'observe',
        gateConfig:
          executionTarget === 'local_ollama'
            ? {
                validMaxCvPercent: activeGate.validMaxCvPercent,
                validMaxDriftPercent: activeGate.validMaxDriftPercent
              }
            : undefined,
        isColdStart: executionTarget === 'local_ollama' ? isColdStart : false,
        skipWarmup: executionTarget === 'local_ollama' ? !includeWarmup : true,
        includeWarmup: executionTarget === 'local_ollama' ? includeWarmup : false,
        includeTeardown: executionTarget === 'local_ollama' ? includeTeardown : false,
        teardownPowerTailS: executionTarget === 'local_ollama' ? teardownPowerTailS : 0,
        host: serverConfig.host,
        bridgeHost: serverConfig.sensorBridgeHost,
        forceSimulation: executionTarget === 'local_ollama' ? !serverConfig.isConnected : Boolean(selectedModel.isEcoLogitsSimulation),
        allowCloudSimulatorFallback: false,
        networkProfileId: executionTarget === 'cloud_model' ? networkProfileId : 'disabled',
        customNetworkJoulesPerByte: parsedCustomJPerByte,
        customNetworkCitation: customNetworkCitation.trim() || undefined,
        networkPowerModel:
          executionTarget === 'cloud_model' &&
          networkProfileId === 'mytton_2024_power_model' &&
          parsedBaseloadW !== undefined
            ? {
                baseloadPowerW: parsedBaseloadW,
                dynamicWPerMbps: parsedDynamicWPerMbps ?? 0,
                scopeNote: powerModelScopeNote.trim() || undefined
              }
            : undefined,
        callbacks: {
          onToken: (_token, accumulated) => {
            setStreamedText(accumulated);
          },
          onPowerTick: (watts, count, elapsedMs) => {
            setCurrentWatts(watts);
            setTokensCount(count);
            setPowerPoints(prev => {
              const updated = [
                ...prev,
                { timestamp: Math.round(elapsedMs), watts, tokens: count, phase: currentPhaseRef.current }
              ];
              return updated.slice(-80);
            });
          },
          onPhaseChange: (newPhase) => {
            currentPhaseRef.current = newPhase;
            setPhase(newPhase);
            addLog('phase', `Fase → ${newPhase}`);
            const phaseStepMap: Record<string, { done: number; label: string }> = {
              baseline_pre: { done: 1, label: lang === 'it' ? '1/5 · Baseline energetica pre-inferenza' : '1/5 · Pre-inference energy baseline' },
              cold_load: { done: 1, label: lang === 'it' ? '1/5 · Cold load modello in memoria' : '1/5 · Model cold load' },
              warmup: { done: 2, label: lang === 'it' ? '2/5 · Warm-up runtime' : '2/5 · Runtime warm-up' },
              prefilling: { done: 2, label: lang === 'it' ? '2/5 · Prefill prompt' : '2/5 · Prompt prefill' },
              decoding: { done: 3, label: lang === 'it' ? '3/5 · Generazione token (decoding)' : '3/5 · Token generation (decoding)' },
              teardown: { done: 4, label: lang === 'it' ? '4/5 · Teardown & power tail' : '4/5 · Teardown & power tail' },
              baseline_post: { done: 4, label: lang === 'it' ? '4/5 · Baseline energetica post-inferenza' : '4/5 · Post-inference energy baseline' },
              completed: { done: 5, label: lang === 'it' ? '5/5 · Completato' : '5/5 · Completed' }
            };
            const mapped = phaseStepMap[newPhase];
            if (mapped) {
              setBenchProgress({
                done: mapped.done,
                total: 5,
                label: `${selectedModel.name} · ${mapped.label}`,
                indeterminate: newPhase !== 'completed'
              });
            }
          }
        }
      });

      const completedEnergyStr = result.totalJoules !== null ? `${result.totalJoules.toFixed(2)} J` : 'UNAVAILABLE';
      const incEnergyStr = result.incrementalJoules !== null ? `${result.incrementalJoules.toFixed(2)} J` : 'N/A';
      addLog('telemetry', `Inferenza completata: Gross ${completedEnergyStr} | Inc ${incEnergyStr} (${result.grossEnergy.domain})`, `Token: ${result.completionTokens}, Durata: ${result.totalDurationMs} ms, Status: ${result.rawStatus}`);

      const validationTask: TestTaskItem = {
        id: 'single-bench-check',
        category: 'Single Run',
        categoryIt: 'Run Singola',
        name: 'Single Bench Evaluation',
        prompt: promptText,
        validationMode,
        requiredJsonKeys:
          validationMode === 'json_keys'
            ? expectedRuleValue.split(',').map(k => k.trim()).filter(Boolean)
            : undefined,
        regexPattern: validationMode === 'regex' ? expectedRuleValue.trim() : undefined,
        expectedSubstring: validationMode === 'substring' ? expectedRuleValue.trim() : undefined,
        expectedExact: validationMode === 'exact_match' ? expectedRuleValue.trim() : undefined,
        expectedGroundTruth: groundTruthReference.trim() || undefined,
        minLength: validationMode === 'non_empty' ? Math.max(1, Number(expectedRuleValue) || 20) : undefined
      };
      const outcome = evaluateTaskOutcome(
        result.responseSnippet,
        validationTask,
        groundTruthReference.trim() || (validationMode === 'exact_match' ? expectedRuleValue.trim() : undefined)
      );
      const {
        ecpcJ,
        ecpcGrossJ,
        ecpcIncrementalJ,
        energyPerOutputTokenCorrectResponsesJ
      } = computeEcpcMetrics({
        totalJoules: result.totalJoules,
        incrementalJoules: result.incrementalJoules,
        isCorrect: outcome.isCorrect,
        completionTokens: result.completionTokens
      });

      const evaluatedResult: BenchmarkResult = {
        ...result,
        evaluation: {
          taskId: validationTask.id,
          isCorrect: outcome.isCorrect,
          correctnessVerdict: outcome.correctnessVerdict,
          complianceStatus: outcome.complianceStatus,
          lexicalOverlapScore: outcome.lexicalOverlapScore,
          lexicalOverlapMethod: outcome.lexicalOverlapMethod,
          scorerId: `schema-validator:${validationMode}`,
          validationReason: outcome.complianceReason,
          complianceReason: outcome.complianceReason,
          correctnessReason: outcome.correctnessReason,
          judgeEnergyJ: null,
          ecpcJ,
          ecpcGrossJ,
          ecpcIncrementalJ,
          energyPerOutputTokenCorrectResponsesJ
        }
      };

      const persisted = await OllamaService.persistResultFile(
        { ...evaluatedResult, reportKind: 'single_run', title: `${evaluatedResult.modelName} (${evaluatedResult.executionTarget})` },
        serverConfig.sensorBridgeConnected ? serverConfig.sensorBridgeHost : undefined
      );
      const savedResult: BenchmarkResult = {
        ...evaluatedResult,
        savedFileId: persisted.fileId || evaluatedResult.runId
      };
      if (persisted.fileId) {
        setSavedFileMsg(`${persisted.fileId}.json`);
      }

      const verdictTag =
        outcome.isCorrect === true
          ? 'PASS'
          : outcome.correctnessVerdict === 'incorrect'
            ? 'FAIL'
            : (outcome.correctnessVerdict || 'UNVERIFIED').toUpperCase();
      addLog(
        outcome.isCorrect === true ? 'success' : outcome.correctnessVerdict === 'incorrect' ? 'error' : 'warn',
        `Valutazione completata: ${verdictTag} (${selectedModel.name})`,
        `${outcome.correctnessReason || outcome.complianceReason}${persisted.fileId ? ` | Salvato: ${persisted.fileId}.json` : ''}`
      );
      setBenchProgress({
        done: 5,
        total: 5,
        label: `${selectedModel.name} · ${verdictTag} (${result.totalDurationMs} ms)`,
        passed: outcome.isCorrect === true ? 1 : 0,
        failed: outcome.correctnessVerdict === 'incorrect' ? 1 : 0,
        indeterminate: false
      });

      setLastResult(savedResult);
      onSaveResult(savedResult);
      setCurrentWatts(selectedHardware.idleWatts);
      setPhase('completed');
    } catch (err: any) {
      setRunError(err?.message || 'Benchmark execution failed');
      setPhase('idle');
      setCurrentWatts(selectedHardware.idleWatts);
      addLog('error', `Benchmark execution failed: ${err?.message || err}`);
      setBenchProgress({
        done: 5,
        total: 5,
        label: `${selectedModel.name} · ERROR`,
        failed: 1,
        indeterminate: false
      });
    } finally {
      setIsRunning(false);
    }
  };

  const handleCopyResult = () => {
    if (!lastResult) return;
    navigator.clipboard.writeText(JSON.stringify(lastResult, null, 2));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleExportSingleCsv = () => {
    if (!lastResult) return;
    const csv = exportCanonicalRunsToCsv([lastResult]);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${lastResult.runId}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const renderResponseText = (text: string) => {
    const thinkMatch = text.match(/<think>([\s\S]*?)<\/think>/);
    if (thinkMatch) {
      const thinkContent = thinkMatch[1].trim();
      const afterContent = text.replace(/<think>[\s\S]*?<\/think>/, '').trim();
      return (
        <div className="space-y-3">
          <div className="border border-purple-500/30 bg-purple-950/20 rounded-xl overflow-hidden">
            <button
              onClick={() => setShowThinking(!showThinking)}
              className="w-full px-4 py-2 bg-purple-950/40 text-purple-300 flex items-center justify-between text-xs font-semibold hover:bg-purple-900/40 transition-colors"
            >
              <span className="flex items-center gap-2">
                <Sparkles className="w-3.5 h-3.5 text-purple-400" />
                Reasoning Chain-of-Thought
              </span>
              {showThinking ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
            {showThinking && (
              <div className="p-4 text-xs font-mono text-purple-200/90 whitespace-pre-wrap leading-relaxed border-t border-purple-500/20 max-h-56 overflow-y-auto">
                {thinkContent}
              </div>
            )}
          </div>
          <div className="whitespace-pre-wrap text-sm text-slate-200 leading-relaxed font-sans">
            {afterContent || 'Generating final answer...'}
          </div>
        </div>
      );
    }
    return <div className="whitespace-pre-wrap text-sm text-slate-200 leading-relaxed font-sans">{text}</div>;
  };

  return (
    <div className="space-y-6">
      {/* Top Configuration Grid */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-5 shadow-xl space-y-4">
        {/* Target Execution Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
          <div className="flex items-center gap-2 bg-slate-950 p-1 rounded-xl border border-slate-800 text-xs font-semibold">
            <button
              type="button"
              disabled={isRunning}
              onClick={() => handleSwitchTarget('local_ollama')}
              title={
                lang === 'it'
                  ? 'Esegue l’inferenza su Ollama locale misurando energia fisica reale tramite Sensor Bridge (o modello TDP se offline)'
                  : 'Runs inference on local Ollama with physical hardware energy telemetry via Sensor Bridge (or TDP model if offline)'
              }
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-all ${
                executionTarget === 'local_ollama'
                  ? 'bg-emerald-500 text-slate-950 font-bold'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <HardDrive className="w-3.5 h-3.5" />
              {lang === 'it' ? 'Locale Ollama' : 'Local Ollama'}
            </button>
            <button
              type="button"
              disabled={isRunning}
              onClick={() => handleSwitchTarget('cloud_model')}
              title={
                lang === 'it'
                  ? 'Esegue chiamate Cloud tramite proxy server (.env) o simulazione EcoLogits separando energia datacenter (C5) e rete WAN'
                  : 'Runs Cloud APIs via server proxy (.env) or EcoLogits simulation with strict separation of datacenter C5 and WAN energy'
              }
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition-all ${
                executionTarget === 'cloud_model'
                  ? 'bg-purple-500 text-slate-950 font-bold'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Cloud className="w-3.5 h-3.5" />
              {lang === 'it' ? 'Modello Cloud (Proxy Server)' : 'Cloud Model (Server Proxy)'}
            </button>
          </div>

          {executionTarget === 'cloud_model' && (
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span className={`px-2.5 py-1 rounded-lg border font-mono text-[11px] ${
                selectedModel.cloudCapability === 'video_impacts'
                  ? 'bg-purple-950/60 border-purple-500/40 text-purple-300'
                  : selectedModel.isEcoLogitsSimulation
                    ? 'bg-cyan-950/60 border-cyan-500/40 text-cyan-300'
                    : activeCloudProvider?.configured
                      ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300'
                      : 'bg-amber-950/50 border-amber-500/40 text-amber-300'
              }`}>
                {selectedModel.cloudCapability === 'video_impacts'
                  ? `${activeCloudProvider?.label || selectedModel.family}: C5 Analytical Model`
                  : selectedModel.isEcoLogitsSimulation
                    ? (lang === 'it'
                        ? 'Simulazione EcoLogits (models.json — Senza API key)'
                        : 'EcoLogits Simulation (models.json — Key-free)')
                    : activeCloudProvider
                      ? `${activeCloudProvider.label}: ${activeCloudProvider.configured ? 'Server Key Active (.env)' : `${activeCloudProvider.envVar} unset`}`
                      : 'Cloud Proxy Ready'}
              </span>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* Target Model */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5 flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                {executionTarget === 'cloud_model' ? (
                  <Cloud className="w-3.5 h-3.5 text-purple-400" />
                ) : (
                  <HardDrive className="w-3.5 h-3.5 text-emerald-400" />
                )}
                {t.bench.modelLabel}
                {onRefreshModels && (
                  <button
                    type="button"
                    onClick={onRefreshModels}
                    disabled={isRunning}
                    title={lang === 'it' ? 'Aggiorna elenco modelli' : 'Refresh model list'}
                    aria-label={lang === 'it' ? 'Aggiorna elenco modelli' : 'Refresh model list'}
                    className="ml-1 text-emerald-400 hover:text-emerald-300 transition-colors p-0.5 rounded hover:bg-slate-800"
                  >
                    <RefreshCcw className={`w-3.5 h-3.5 ${serverConfig.isChecking ? 'animate-spin' : ''}`} />
                  </button>
                )}
              </span>
              {executionTarget === 'local_ollama' && installedModels.length > 0 && (
                <span className="text-[10px] text-emerald-400 font-mono">
                  {installedModels.length} live
                </span>
              )}
              {executionTarget === 'cloud_model' && (
                <span className="text-[10px] text-purple-300 font-mono">
                  {configuredLiveCloudModels.length} live
                </span>
              )}
            </label>
            <select
              value={selectedModel.id}
              onChange={(e) => {
                const pool = executionTarget === 'cloud_model' ? cloudSelectablePool : installedModels;
                const found = pool.find(m => m.id === e.target.value);
                if (found) setSelectedModel(found);
              }}
              disabled={isRunning || (executionTarget === 'local_ollama' && installedModels.length === 0)}
              aria-label={t.bench.modelLabel}
              className="w-full bg-slate-950 border border-slate-700/80 rounded-xl px-3 py-2 text-xs font-semibold text-slate-200 focus:outline-none focus:border-emerald-500 transition-all cursor-pointer disabled:opacity-60"
            >
              {executionTarget === 'cloud_model' ? (
                <>
                  <optgroup label={lang === 'it' ? 'API Live (Provider attivi in .env)' : 'Live APIs (Active .env Providers)'}>
                    {configuredLiveCloudModels.length > 0 ? (
                      configuredLiveCloudModels.map(m => (
                        <option key={m.id} value={m.id}>
                          [API LIVE] {m.name}
                        </option>
                      ))
                    ) : (
                      <option value="cloud:none" disabled>
                        {lang === 'it'
                          ? 'Nessuna chiave API attiva in .env (usa Simulazione sotto)'
                          : 'No active .env API keys (use Simulation below)'}
                      </option>
                    )}
                  </optgroup>
                  <optgroup label={lang === 'it' ? 'Simulazione EcoLogits (models.json — Senza API Key)' : 'EcoLogits Simulation (models.json — Key-Free)'}>
                    {ecoLogitsTextSimModels.map(m => (
                      <option key={m.id} value={m.id}>
                        [SIM] {m.name.replace(' [Simulazione EcoLogits]', '').replace(' [Simulazione EcoLogits / Roofline]', '')}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label={lang === 'it' ? 'EcoLogits Video Impacts (C5 Analitico)' : 'EcoLogits Video Impacts (C5 Analytical)'}>
                    {ecoLogitsVideoSimModels.map(m => (
                      <option key={m.id} value={m.id}>
                        [VIDEO C5] {m.name}
                      </option>
                    ))}
                  </optgroup>
                </>
              ) : installedModels.length > 0 ? (
                <optgroup label={lang === 'it' ? 'Modelli Installati su Ollama Locale' : 'Installed Models on This PC'}>
                  {installedModels.map(m => (
                    <option key={m.id} value={m.id}>
                      [LIVE] {m.name} ({m.parameterLabel}) — {m.memorySizeGB}GB
                    </option>
                  ))}
                </optgroup>
              ) : (
                <option value="local:none">
                  {lang === 'it' ? 'Nessun modello Ollama rilevato sul PC' : 'No local Ollama models detected'}
                </option>
              )}
            </select>
            <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-400 px-1">
              <span>{executionTarget === 'cloud_model' ? 'Active params:' : 'VRAM:'} <strong className="text-slate-200">{executionTarget === 'cloud_model' ? selectedModel.parameterLabel : `${modelVramGB} GB`}</strong></span>
              <span>
                {executionTarget === 'cloud_model'
                  ? selectedModel.isEcoLogitsSimulation
                    ? `EcoLogits Sim (${selectedModel.cloudProviderId})`
                    : `Live Proxy (${selectedModel.cloudProviderId})`
                  : (selectedModel.isInstalledOnOllama ? 'Local /api/tags' : 'Ollama Offline')}
              </span>
            </div>

            {onNavigateToComparator && (
              <button
                type="button"
                onClick={onNavigateToComparator}
                title={
                  lang === 'it'
                    ? 'Apri il comparatore multi-modello per misurare la frontiera di Pareto Energia vs Accuratezza'
                    : 'Open multi-model comparator to measure the Energy vs Accuracy Pareto frontier'
                }
                className="mt-2.5 w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-950 hover:bg-slate-800 border border-emerald-500/30 text-emerald-300 text-xs font-bold transition-all shadow-md group"
              >
                <Plus className="w-3.5 h-3.5 text-emerald-400 group-hover:scale-110 transition-transform" />
                {lang === 'it' ? 'Confronta Modelli (Pareto Suite)' : 'Compare Models (Pareto Suite)'}
              </button>
            )}
          </div>

          {/* Auto-Detected Hardware Platform (Read-Only Device Telemetry) */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5 flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5 text-teal-400" />
                {t.bench.hardwareLabel}
              </span>
              {onRedetectHardware && (
                <button
                  type="button"
                  onClick={onRedetectHardware}
                  disabled={isRunning}
                  title={lang === 'it' ? 'Rileva nuovamente hardware dispositivo' : 'Re-scan host hardware'}
                  className="text-[10px] text-teal-400 hover:text-teal-300 font-mono flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3" />
                  AUTO
                </button>
              )}
            </label>
            <div
              className="w-full bg-slate-950/90 border border-teal-500/30 rounded-xl px-3 py-2 text-xs font-semibold text-slate-100 truncate"
              title={selectedHardware.name}
            >
              {selectedHardware.name}
            </div>
            <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400 px-1 tabular-nums">
              <span>Idle: <strong className="text-slate-200">{selectedHardware.idleWatts}W</strong></span>
              <span>Max: <strong className="text-slate-200">{selectedHardware.maxComputeWatts}W</strong></span>
              <span>{hostHardware ? `${hostHardware.ramGB}GB RAM` : `BW: ${selectedHardware.memoryBandwidthGBs} GB/s`}</span>
            </div>
          </div>

          {/* Quantization */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5 flex items-center gap-1.5">
              <Zap className="w-3.5 h-3.5 text-amber-400" />
              {t.bench.quantLabel}
            </label>
            <select
              value={selectedQuant.id}
              disabled={true}
              aria-label={t.bench.quantLabel}
              className="w-full bg-slate-950 border border-slate-700/80 rounded-xl px-3 py-2 text-xs font-semibold text-slate-200 focus:outline-none focus:border-amber-500 transition-all cursor-not-allowed opacity-85"
            >
              {QUANTIZATION_LEVELS.map(q => (
                <option key={q.id} value={q.id}>
                  {q.name}
                </option>
              ))}
              {!QUANTIZATION_LEVELS.some(q => q.id === selectedQuant.id) && (
                <option value={selectedQuant.id}>
                  {selectedQuant.name}
                </option>
              )}
            </select>
            <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400 px-1 tabular-nums">
              <span>Bits/weight: <strong className="text-slate-200">{executionTarget === 'cloud_model' ? 'Remote C5' : selectedQuant.bitsPerWeight}</strong></span>
              <span>Est. Speed: <strong className="text-slate-200">{speeds.genTokensPerSec} t/s</strong></span>
            </div>
          </div>

          {/* Carbon Grid & Cost */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5 flex items-center gap-1.5">
              <Leaf className="w-3.5 h-3.5 text-emerald-400" />
              {t.bench.regionLabel}
            </label>
            <select
              value={selectedRegion.code}
              onChange={(e) => {
                const found = CARBON_GRID_REGIONS.find(r => r.code === e.target.value);
                if (found) setSelectedRegion(found);
              }}
              disabled={isRunning}
              aria-label={t.bench.regionLabel}
              className="w-full bg-slate-950 border border-slate-700/80 rounded-xl px-3 py-2 text-xs font-semibold text-slate-200 focus:outline-none focus:border-emerald-500 transition-all cursor-pointer"
            >
              {CARBON_GRID_REGIONS.map(r => (
                <option key={r.code} value={r.code}>
                  {r.flag} {r.name} ({r.gCO2PerKWh} g/kWh)
                </option>
              ))}
            </select>
            <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400 px-1 tabular-nums">
              <span>Grid: <strong className="text-slate-200">{selectedRegion.gCO2PerKWh} g/kWh</strong></span>
              <span>Tariff: <strong className="text-slate-200">{selectedRegion.currencySymbol}{selectedRegion.defaultCostPerKWh}/kWh</strong></span>
            </div>
          </div>
        </div>

        {executionTarget === 'cloud_model' && (
          <CloudEnvStatusPanel
            lang={lang}
            cloudProviders={cloudProviders}
            isChecking={isCheckingCloudProviders}
            onRefresh={refreshCloudProviders}
          />
        )}

        {/* Protocol Strip */}
        <div className="pt-3 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
              {lang === 'it' ? 'Protocollo:' : 'Protocol:'}
            </span>

            <div className="flex items-center bg-slate-950 border border-slate-800 rounded-lg p-0.5 text-[11px]">
              <button
                type="button"
                disabled={isRunning}
                onClick={() => handleEnvModeChange('quiet_lab')}
                title={
                  lang === 'it'
                    ? 'Protocollo rigido da laboratorio: imposta Gate CV ≤ 10% e Drift ≤ 15%'
                    : 'Strict lab protocol: sets Gate CV ≤ 10% and Drift ≤ 15%'
                }
                className={`px-2.5 py-1 rounded-md font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  envMode === 'quiet_lab' ? 'bg-teal-500/20 text-teal-300 border border-teal-500/40' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Quiet Lab
              </button>
              <button
                type="button"
                disabled={isRunning}
                onClick={() => handleEnvModeChange('real_world')}
                title={
                  lang === 'it'
                    ? 'Calibrazione desktop reale (Windows/macOS): imposta Gate CV ≤ 25% e Drift ≤ 20%'
                    : 'Real-world desktop calibration: sets Gate CV ≤ 25% and Drift ≤ 20%'
                }
                className={`px-2.5 py-1 rounded-md font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  envMode === 'real_world' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Real-World Idle
              </button>
            </div>

            {executionTarget === 'local_ollama' && (
              <div className="relative flex items-center gap-1">
                <button
                  type="button"
                  disabled={isRunning}
                  onClick={() => setShowGatePanel((prev) => !prev)}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-mono tabular-nums transition-colors whitespace-nowrap shrink-0 ${
                    activeGate.preset === 'custom'
                      ? 'bg-amber-500/15 text-amber-300 border-amber-500/40 hover:bg-amber-500/20'
                      : showGatePanel
                        ? 'bg-slate-800 text-slate-100 border-slate-600'
                        : 'bg-slate-950 text-slate-300 border-slate-800 hover:border-slate-700'
                  }`}
                  title={
                    lang === 'it'
                      ? 'Configura le soglie metrologiche CV e Drift per la validazione della baseline'
                      : 'Configure CV and Drift metrological thresholds for baseline validation'
                  }
                >
                  <SlidersHorizontal className="w-3 h-3 text-teal-400" />
                  <span>
                    Gate: CV ≤ {activeGate.validMaxCvPercent}% · Drift ≤ {activeGate.validMaxDriftPercent}%
                  </span>
                  {activeGate.preset === 'custom' && (
                    <span className="text-[10px] font-sans font-semibold text-amber-300">
                      ({lang === 'it' ? 'Custom' : 'Custom'})
                    </span>
                  )}
                  {showGatePanel ? <ChevronUp className="w-3 h-3 text-slate-400" /> : <ChevronDown className="w-3 h-3 text-slate-400" />}
                </button>

                <div className="relative group">
                  <button
                    type="button"
                    aria-label={lang === 'it' ? 'Spiegazione soglie CV e Drift' : 'CV and Drift threshold explanation'}
                    className="p-1 rounded-md text-slate-400 hover:text-teal-300 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-teal-400 transition-colors"
                  >
                    <Info className="w-3.5 h-3.5" />
                  </button>
                  <div
                    role="tooltip"
                    className="pointer-events-none opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150 absolute left-0 sm:left-auto sm:right-0 top-full mt-2 w-80 z-30 bg-slate-950 border border-slate-700 rounded-xl p-3 shadow-2xl text-[11px] leading-relaxed text-slate-300 space-y-1.5"
                  >
                    <p className="font-semibold text-white">
                      {lang === 'it' ? 'Soglie del Quality Gate (Baseline Idle)' : 'Quality Gate Thresholds (Idle Baseline)'}
                    </p>
                    <p>
                      <strong className="text-teal-300 font-mono tabular-nums">CV max (--gate-valid-cv):</strong>{' '}
                      {lang === 'it'
                        ? 'oscillazione % della potenza a riposo tra blocchi Pre/Post. Lab = 10%, Desktop reale = 25%.'
                        : '% variance of idle baseline power across Pre/Post blocks. Lab = 10%, Desktop = 25%.'}
                    </p>
                    <p>
                      <strong className="text-teal-300 font-mono tabular-nums">Drift max (--gate-valid-drift):</strong>{' '}
                      {lang === 'it'
                        ? 'deriva % della baseline tra prima e dopo l’inferenza (es. riscaldamento CPU o processi OS). Lab = 15%, Desktop = 20%.'
                        : '% shift between pre- and post-inference idle median (e.g. thermal or OS load drift). Lab = 15%, Desktop = 20%.'}
                    </p>
                    <p className="text-[10px] text-amber-300/90 border-t border-slate-800 pt-1">
                      {lang === 'it'
                        ? 'Tetti di sicurezza: 50% CV / 40% Drift. I valori applicati restano salvati in JSON/CSV per confrontare i run in modo trasparente.'
                        : 'Safety caps: 50% CV / 40% Drift. Applied thresholds are saved in JSON/CSV for auditability.'}
                    </p>
                  </div>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <label
                className={`flex items-center gap-1.5 text-[11px] select-none bg-slate-950 border border-slate-800 px-2.5 py-1 rounded-lg ${
                  executionTarget === 'cloud_model' ? 'opacity-45 cursor-not-allowed text-slate-500' : 'text-slate-300 cursor-pointer'
                }`}
                title={
                  executionTarget === 'cloud_model'
                    ? lang === 'it'
                      ? 'Non applicabile a servizi Cloud remoti'
                      : 'Not applicable to remote Cloud services'
                    : lang === 'it'
                      ? 'Scarica prima il modello dalla RAM/VRAM per misurare in modo isolato l’energia di caricamento pesi (cold_load)'
                      : 'Unloads model from RAM/VRAM first to isolate weight loading energy (cold_load) from inference'
                }
              >
                <input
                  type="checkbox"
                  checked={executionTarget === 'local_ollama' && isColdStart}
                  disabled={isRunning || executionTarget === 'cloud_model'}
                  onChange={(e) => setIsColdStart(e.target.checked)}
                  className="accent-indigo-500 rounded"
                />
                <span>{lang === 'it' ? 'Cold-Load isolato' : 'Isolated Cold-Load'}</span>
              </label>

              <label
                className={`flex items-center gap-1.5 text-[11px] select-none bg-slate-950 border border-slate-800 px-2.5 py-1 rounded-lg ${
                  executionTarget === 'cloud_model' ? 'opacity-45 cursor-not-allowed text-slate-500' : 'text-slate-300 cursor-pointer'
                }`}
                title={
                  executionTarget === 'cloud_model'
                    ? lang === 'it'
                      ? 'Non applicabile a servizi Cloud remoti'
                      : 'Not applicable to remote Cloud services'
                    : lang === 'it'
                      ? 'Esegue un micro-prompt diagnostico di warm-up prima dell’inferenza principale e lo separa come fase warm_up'
                      : 'Runs a short warm-up inference before the measured prompt and isolates it in the warm_up phase'
                }
              >
                <input
                  type="checkbox"
                  checked={executionTarget === 'local_ollama' && includeWarmup}
                  disabled={isRunning || executionTarget === 'cloud_model'}
                  onChange={(e) => setIncludeWarmup(e.target.checked)}
                  className="accent-amber-500 rounded"
                />
                <span>{lang === 'it' ? 'Warm-up diagnostico' : 'Diagnostic Warm-up'}</span>
              </label>

              <label
                className={`flex items-center gap-1.5 text-[11px] select-none bg-slate-950 border border-slate-800 px-2.5 py-1 rounded-lg ${
                  executionTarget === 'cloud_model' ? 'opacity-45 cursor-not-allowed text-slate-500' : 'text-slate-300 cursor-pointer'
                }`}
                title={
                  executionTarget === 'cloud_model'
                    ? lang === 'it'
                      ? 'Non applicabile a servizi Cloud remoti'
                      : 'Not applicable to remote Cloud services'
                    : lang === 'it'
                      ? 'Scarica il modello e registra la coda di potenza residua (power-tail) prima di acquisire la baseline post-inferenza'
                      : 'Unloads model and records post-inference power tail before capturing the post-run baseline'
                }
              >
                <input
                  type="checkbox"
                  checked={executionTarget === 'local_ollama' && includeTeardown}
                  disabled={isRunning || executionTarget === 'cloud_model'}
                  onChange={(e) => setIncludeTeardown(e.target.checked)}
                  className="accent-slate-400 rounded"
                />
                <span>{lang === 'it' ? 'Teardown + Tail' : 'Teardown + Tail'}</span>
              </label>

              {executionTarget === 'local_ollama' && includeTeardown && (
                <label
                  className="flex items-center gap-1.5 text-[11px] font-mono text-slate-400 bg-slate-950 border border-slate-800 px-2 py-0.5 rounded-lg"
                  title={
                    lang === 'it'
                      ? 'Durata (in secondi) della finestra di raffreddamento/coda elettrica registrata nella fase teardown'
                      : 'Duration (in seconds) of the post-inference power decay tail captured during teardown'
                  }
                >
                  <span>tail</span>
                  <input
                    type="number"
                    min={0}
                    max={10}
                    step={0.5}
                    disabled={isRunning}
                    value={teardownPowerTailS}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v)) setTeardownPowerTailS(Math.max(0, Math.min(10, v)));
                    }}
                    className="w-12 bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-slate-200 font-mono tabular-nums text-[11px] focus:outline-none focus:border-cyan-500"
                  />
                  <span>s</span>
                </label>
              )}
            </div>
          </div>

          <div className="text-[11px] font-mono text-slate-400 flex items-center gap-2">
            {executionTarget === 'local_ollama' ? (
              <span className={serverConfig.sensorBridgeConnected ? 'text-emerald-400 font-semibold' : 'text-amber-400'}>
                {serverConfig.sensorBridgeConnected
                  ? `Bridge: ${serverConfig.sensorBridgeProvider}${serverConfig.bridgeQuiescence ? (serverConfig.bridgeQuiescence.quiet_ready ? ' (Quiescent)' : ' (Noisy Idle)') : ''}`
                  : 'Wattage: Physics Modelled'}
              </span>
            ) : (
              <span className="text-purple-300 font-semibold">
                Boundary: cloud_server {networkProfileId === 'disabled' ? '(network_nic: disabled)' : `+ network_nic (${networkProfileId})`}
              </span>
            )}
          </div>
        </div>

        {executionTarget === 'local_ollama' && showGatePanel && (
          <div className="mt-3 pt-3 border-t border-slate-800/80 bg-slate-950/60 rounded-xl p-3.5 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-200 flex items-center gap-1.5">
                  <SlidersHorizontal className="w-3.5 h-3.5 text-teal-400" />
                  {lang === 'it' ? 'Calibrazione Soglie Quality Gate (Bridge Fisico)' : 'Quality Gate Threshold Calibration (Physical Bridge)'}
                </h4>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  {lang === 'it'
                    ? 'Regola quanto rumore di fondo (CV) e deriva termica/OS (Drift) sono tollerati prima di declassare una misura a UNCERTAIN/UNAVAILABLE.'
                    : 'Controls how much idle background variance (CV) and pre/post shift (Drift) are tolerated before downgrading a run.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={isRunning}
                  onClick={() => applyGatePreset('quiet_lab')}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors whitespace-nowrap shrink-0 ${
                    activeGate.preset === 'quiet_lab_strict'
                      ? 'bg-teal-500/20 text-teal-300 border-teal-500/40'
                      : 'bg-slate-900 text-slate-300 border-slate-700 hover:border-slate-500'
                  }`}
                >
                  Quiet Lab (10% / 15%)
                </button>
                <button
                  type="button"
                  disabled={isRunning}
                  onClick={() => applyGatePreset('real_world')}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors whitespace-nowrap shrink-0 ${
                    activeGate.preset === 'real_world_desktop'
                      ? 'bg-teal-500/20 text-teal-300 border-teal-500/40'
                      : 'bg-slate-900 text-slate-300 border-slate-700 hover:border-slate-500'
                  }`}
                >
                  Desktop Win/macOS (25% / 20%)
                </button>
                {activeGate.preset === 'custom' && (
                  <button
                    type="button"
                    disabled={isRunning}
                    onClick={() => applyGatePreset(envMode)}
                    className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] text-slate-300 bg-slate-900 border border-slate-700 hover:border-slate-500 transition-colors whitespace-nowrap shrink-0"
                    title={lang === 'it' ? 'Ripristina il preset della modalità attiva' : 'Reset to active mode preset'}
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reset
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="bg-slate-900/70 border border-slate-800 rounded-lg p-2.5 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="gate-valid-cv-input" className="text-[11px] font-semibold text-slate-200">
                    {lang === 'it' ? 'CV max baseline (--gate-valid-cv)' : 'Max baseline CV (--gate-valid-cv)'}
                  </label>
                  <div className="flex items-center gap-1">
                    <input
                      id="gate-valid-cv-input"
                      type="number"
                      min={GATE_THRESHOLD_CEILINGS.minPercent}
                      max={GATE_THRESHOLD_CEILINGS.maxCvPercent}
                      step={0.5}
                      disabled={isRunning}
                      value={gateMaxCvPercent}
                      onChange={(e) => {
                        const raw = Number(e.target.value);
                        if (Number.isFinite(raw)) {
                          setGateMaxCvPercent(
                            Math.min(GATE_THRESHOLD_CEILINGS.maxCvPercent, Math.max(GATE_THRESHOLD_CEILINGS.minPercent, raw))
                          );
                        }
                      }}
                      className="w-16 bg-slate-950 border border-slate-700 rounded px-2 py-0.5 text-right text-slate-100 font-mono tabular-nums text-[11px] focus:outline-none focus:border-teal-500"
                    />
                    <span className="text-[11px] font-mono text-slate-400">%</span>
                  </div>
                </div>
                <p className="text-[10px] text-slate-400 leading-snug">
                  {lang === 'it'
                    ? 'Variazione % dei watt idle tra i blocchi di baseline. Su laptop Windows 11 attivi (antivirus, browser, servizi) valori tra 15% e 25% evitano falsi blocchi; tetto massimo 50%.'
                    : '% fluctuation of idle power across baseline blocks. On active Windows 11 laptops, 15%–25% avoids false rejections; safety cap 50%.'}
                </p>
              </div>

              <div className="bg-slate-900/70 border border-slate-800 rounded-lg p-2.5 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="gate-valid-drift-input" className="text-[11px] font-semibold text-slate-200">
                    {lang === 'it' ? 'Drift max Pre/Post (--gate-valid-drift)' : 'Max Pre/Post Drift (--gate-valid-drift)'}
                  </label>
                  <div className="flex items-center gap-1">
                    <input
                      id="gate-valid-drift-input"
                      type="number"
                      min={GATE_THRESHOLD_CEILINGS.minPercent}
                      max={GATE_THRESHOLD_CEILINGS.maxDriftPercent}
                      step={0.5}
                      disabled={isRunning}
                      value={gateMaxDriftPercent}
                      onChange={(e) => {
                        const raw = Number(e.target.value);
                        if (Number.isFinite(raw)) {
                          setGateMaxDriftPercent(
                            Math.min(GATE_THRESHOLD_CEILINGS.maxDriftPercent, Math.max(GATE_THRESHOLD_CEILINGS.minPercent, raw))
                          );
                        }
                      }}
                      className="w-16 bg-slate-950 border border-slate-700 rounded px-2 py-0.5 text-right text-slate-100 font-mono tabular-nums text-[11px] focus:outline-none focus:border-teal-500"
                    />
                    <span className="text-[11px] font-mono text-slate-400">%</span>
                  </div>
                </div>
                <p className="text-[10px] text-slate-400 leading-snug">
                  {lang === 'it'
                    ? 'Differenza % della potenza idle tra inizio e fine test (deriva termica o cambio carico OS). Lab = 15%, Desktop = 20%; tetto massimo 40%.'
                    : '% idle shift between start and end of inference (thermal or background load drift). Lab = 15%, Desktop = 20%; safety cap 40%.'}
                </p>
              </div>
            </div>

            <p className="text-[10px] text-amber-300/90 font-mono">
              {lang === 'it'
                ? `Audit attivo: ${activeGate.preset} (CV ≤ ${activeGate.validMaxCvPercent}% · Drift ≤ ${activeGate.validMaxDriftPercent}%) — salvato nei report JSON/CSV per non mescolare confronti con soglie diverse.`
                : `Active audit: ${activeGate.preset} (CV ≤ ${activeGate.validMaxCvPercent}% · Drift ≤ ${activeGate.validMaxDriftPercent}%) — saved in JSON/CSV so runs with different thresholds stay distinct.`}
            </p>
          </div>
        )}

        {executionTarget === 'cloud_model' && (
          <div className="mt-3 pt-3 border-t border-slate-800/80 space-y-2 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <label className="text-[11px] font-bold uppercase tracking-wider text-teal-300 flex items-center gap-1.5">
                <Wifi className="w-3.5 h-3.5" />
                {lang === 'it' ? 'Profilo Rete WAN (Opt-in):' : 'WAN Network Profile (Opt-in):'}
              </label>
              <select
                disabled={isRunning}
                value={networkProfileId}
                onChange={(e) => {
                  setNetworkProfileId(e.target.value as NetworkProfileId);
                  setRunError(null);
                }}
                title={
                  lang === 'it'
                    ? 'Modello opzionale per stimare l’energia di trasferimento rete WAN (mai sommata al datacenter né validata GUM)'
                    : 'Optional model to estimate WAN network transfer energy (never summed with datacenter energy or GUM-qualified)'
                }
                className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1 text-[11px] font-mono text-slate-200 focus:outline-none focus:border-teal-500 max-w-full"
              >
                <optgroup label={lang === 'it' ? 'Predefinito' : 'Default'}>
                  <option value="disabled">{VERIFIED_NETWORK_PROFILES.disabled.label}</option>
                </optgroup>
                <optgroup label={lang === 'it' ? 'Post-2020 — Allocazione Media (kWh/GB)' : 'Post-2020 — Average Allocation (kWh/GB)'}>
                  <option value="carbon_trust_2021_fixed">{VERIFIED_NETWORK_PROFILES.carbon_trust_2021_fixed.label}</option>
                  <option value="carbon_trust_2021_mobile">{VERIFIED_NETWORK_PROFILES.carbon_trust_2021_mobile.label}</option>
                  <option value="swdm_v4_2024_global_network">{VERIFIED_NETWORK_PROFILES.swdm_v4_2024_global_network.label}</option>
                </optgroup>
                <optgroup label={lang === 'it' ? '2024 — Modello di Potenza (Time-Based)' : '2024 — Power Model (Time-Based)'}>
                  <option value="mytton_2024_power_model">{VERIFIED_NETWORK_PROFILES.mytton_2024_power_model.label}</option>
                </optgroup>
                <optgroup label={lang === 'it' ? 'Personalizzato & Storici / Legacy (pre-2020)' : 'Custom & Historical / Legacy (pre-2020)'}>
                  <option value="custom_explicit">
                    {lang === 'it' ? 'Custom Esplicito (J/byte + fonte utente)' : 'Custom Explicit (Caller J/byte + source)'}
                  </option>
                  <option value="aslan_2018_fixed_2015">{VERIFIED_NETWORK_PROFILES.aslan_2018_fixed_2015.label}</option>
                  <option value="baliga_2011_public_cloud">{VERIFIED_NETWORK_PROFILES.baliga_2011_public_cloud.label}</option>
                </optgroup>
              </select>
            </div>

            {networkProfileId === 'custom_explicit' ? (
              <div className="space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="number"
                    step="any"
                    min="0"
                    disabled={isRunning}
                    value={customNetworkJPerByte}
                    onChange={(e) => setCustomNetworkJPerByte(e.target.value)}
                    placeholder="J/byte (es. 0.0000234)"
                    className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-white"
                  />
                  <input
                    type="text"
                    disabled={isRunning}
                    value={customNetworkCitation}
                    onChange={(e) => setCustomNetworkCitation(e.target.value)}
                    placeholder={lang === 'it' ? 'Fonte / perimetro energetico (es. DOI, anno, tecnologia)' : 'Source citation & system boundary'}
                    className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-white"
                  />
                </div>
                <p className="text-[11px] font-mono text-slate-400">
                  Modello, non validato su hardware (qualifiedForGum = false).
                </p>
              </div>
            ) : networkProfileId === 'mytton_2024_power_model' ? (
              <div className="bg-slate-950/80 border border-amber-500/30 rounded-lg p-2.5 space-y-2 text-[11px] font-mono">
                <div className="flex flex-wrap items-center justify-between gap-2 text-amber-300">
                  <span className="font-bold">Modello, non validato su hardware • qualifiedForGum = false</span>
                  <span className="text-slate-400">DOI: {VERIFIED_NETWORK_PROFILES.mytton_2024_power_model.doi}</span>
                </div>
                <p className="text-slate-300">
                  Equazione: <strong>E_net = (P_b + P_u · R_Mbps) · Δt</strong> — decomposta in quota statica temporale (P_b · Δt) + quota dinamica (P_u · 8·B / 10⁶).
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input
                    type="number"
                    step="any"
                    min="0"
                    disabled={isRunning}
                    value={powerModelBaseloadW}
                    onChange={(e) => setPowerModelBaseloadW(e.target.value)}
                    placeholder="P_b Baseload [W] (obblig.)"
                    className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-white"
                  />
                  <input
                    type="number"
                    step="any"
                    min="0"
                    disabled={isRunning}
                    value={powerModelDynamicWPerMbps}
                    onChange={(e) => setPowerModelDynamicWPerMbps(e.target.value)}
                    placeholder="P_u Dinamica [W/Mbps] (def. 0)"
                    className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-white"
                  />
                  <input
                    type="text"
                    disabled={isRunning}
                    value={powerModelScopeNote}
                    onChange={(e) => setPowerModelScopeNote(e.target.value)}
                    placeholder={lang === 'it' ? 'Perimetro (es. FTTH, CPE escluso)' : 'Boundary (e.g., FTTH, CPE excl.)'}
                    className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-white"
                  />
                </div>
              </div>
            ) : (
              <div className="text-[11px] font-mono text-slate-400 bg-slate-950/70 border border-slate-800 rounded-lg p-2.5 space-y-1">
                {networkProfileId === 'disabled' ? (
                  <p>
                    {lang === 'it'
                      ? 'Stima di rete disabilitata (default): restituisce N/A (non stimata / esclusa dal perimetro), mai 0 J fisici.'
                      : 'Network estimation disabled (default): returns N/A (unestimated / excluded from boundary), never 0 J physical consumption.'}
                  </p>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-slate-200">
                        {VERIFIED_NETWORK_PROFILES[networkProfileId].originalValue} →{' '}
                        <strong>{VERIFIED_NETWORK_PROFILES[networkProfileId].joulesPerByte} J/byte</strong>
                        {VERIFIED_NETWORK_PROFILES[networkProfileId].doi
                          ? ` • DOI: ${VERIFIED_NETWORK_PROFILES[networkProfileId].doi}`
                          : ' • White Paper (no DOI)'}{' '}
                        (dati {VERIFIED_NETWORK_PROFILES[networkProfileId].dataReferenceYear})
                      </span>
                      {VERIFIED_NETWORK_PROFILES[networkProfileId].temporalStatus === 'historical_legacy' && (
                        <span className="px-1.5 py-0.5 border border-amber-500/40 bg-amber-950/60 text-amber-300 font-bold uppercase text-[10px]">
                          historical_legacy
                        </span>
                      )}
                      {!VERIFIED_NETWORK_PROFILES[networkProfileId].technologySpecific && (
                        <span className="px-1.5 py-0.5 border border-rose-500/40 bg-rose-950/60 text-rose-300 font-bold uppercase text-[10px]">
                          Media globale mista
                        </span>
                      )}
                    </div>
                    <p>
                      Incluso: {VERIFIED_NETWORK_PROFILES[networkProfileId].includedBoundary.join(', ')} | Escluso:{' '}
                      {VERIFIED_NETWORK_PROFILES[networkProfileId].excludedComponents.join(', ')}
                    </p>
                    {VERIFIED_NETWORK_PROFILES[networkProfileId].usageWarning && (
                      <p
                        className={
                          !VERIFIED_NETWORK_PROFILES[networkProfileId].technologySpecific
                            ? 'text-rose-300 font-semibold'
                            : 'text-amber-300/90'
                        }
                      >
                        {VERIFIED_NETWORK_PROFILES[networkProfileId].usageWarning}
                      </p>
                    )}
                    <p className="text-slate-400">
                      Non intercambiabile con: {VERIFIED_NETWORK_PROFILES[networkProfileId].nonInterchangeableWith.join(', ')}.
                    </p>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="mb-4">
        <ExecutionModeAdvisory
          lang={lang}
          context="bench"
          baselineProtocol={baselineProtocol}
          networkInfo={serverConfig.networkInfo}
          bridgeConnected={serverConfig.sensorBridgeConnected}
          headlessCommand={`npm run benchmark:headless -- --no-ui --mode single --model ${
            !selectedModel.isCloud && selectedModel.tag !== 'none' ? selectedModel.tag : 'llama3.2:1b'
          } --baseline-protocol baseline-v2`}
        />
      </div>

      <div className="mb-6">
        <ExecutionTerminal
          title="casualwatt-metrology ~ live test bench execution stream"
          logs={terminalLogs}
          isRunning={isRunning}
          progress={benchProgress}
          onClear={() => {
            setTerminalLogs([]);
            if (!isRunning) setBenchProgress(null);
          }}
          maxHeight="max-h-60"
        />
      </div>

      {runError && (
        <div className="bg-rose-950/50 border border-rose-500/40 text-rose-200 rounded-xl p-4 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
          <span>{runError}</span>
        </div>
      )}

      {/* Main Execution & Telemetry Area */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column: Prompt Input & Action */}
        <div className="lg:col-span-5 space-y-4">
          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-5 shadow-xl flex flex-col">
            <div className="mb-3">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                  {lang === 'it' ? 'Prompt di Inferenza' : 'Inference Prompt'}
                </span>
                <span className="text-xs text-slate-400 font-mono tabular-nums">
                  ~{Math.round(promptText.length / 3.8)} prompt tokens
                </span>
              </div>

              <div className="flex flex-wrap gap-1.5 mb-2">
                {SAMPLE_PROMPTS.map((p, idx) => (
                  <button
                    key={idx}
                    type="button"
                    disabled={isRunning}
                    title={p.prompt}
                    onClick={() => {
                      setPromptText(p.prompt);
                      setValidationMode(p.validationMode);
                      setExpectedRuleValue(p.expectedRuleValue);
                      setGroundTruthReference(p.groundTruthReference || '');
                    }}
                    className="text-[11px] px-2.5 py-1 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700/50 transition-all"
                  >
                    {lang === 'it' ? p.labelIt : p.label}
                  </button>
                ))}
              </div>
            </div>

            <textarea
              value={promptText}
              onChange={(e) => setPromptText(e.target.value)}
              disabled={isRunning}
              rows={5}
              placeholder={t.bench.customPrompt}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs sm:text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-emerald-500 transition-all resize-none font-mono"
            />

            {/* Two-Tier Evaluation Strip: 1) Structural Compliance Rule, 2) Ground Truth Reference */}
            <div className="mt-3 p-3 rounded-xl bg-slate-950/70 border border-slate-800/90 space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
                  {lang === 'it' ? '1. Regola di Conformità Strutturale' : '1. Structural Compliance Rule'}
                </span>
                <span className="text-[10px] font-mono text-slate-500">
                  {lang === 'it' ? 'Regole sintattiche (pass/fail)' : 'Syntax rules (pass/fail)'}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                <select
                  value={validationMode}
                  disabled={isRunning}
                  onChange={(e) => setValidationMode(e.target.value as SchemaValidationMode)}
                  aria-label="Validation mode"
                  title={
                    lang === 'it'
                      ? 'Scegli la regola sintattica per verificare la conformità strutturale (Regex, testo contenuto, chiavi JSON, esatto o lunghezza minima)'
                      : 'Choose syntax rule to check structural compliance (Regex, substring, JSON keys, exact match, or minimum length)'
                  }
                  className="sm:col-span-4 bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-[11px] text-slate-200 font-semibold"
                >
                  <option value="regex">Regex</option>
                  <option value="substring">{lang === 'it' ? 'Contiene testo' : 'Substring'}</option>
                  <option value="json_keys">{lang === 'it' ? 'Chiavi JSON' : 'JSON Keys'}</option>
                  <option value="exact_match">{lang === 'it' ? 'Esatto' : 'Exact Match'}</option>
                  <option value="non_empty">{lang === 'it' ? 'Lunghezza min' : 'Min Length'}</option>
                </select>
                <input
                  type="text"
                  value={expectedRuleValue}
                  disabled={isRunning}
                  onChange={(e) => setExpectedRuleValue(e.target.value)}
                  title={
                    lang === 'it'
                      ? 'Pattern, sottostringa o elenco di chiavi JSON separate da virgola richieste nella risposta'
                      : 'Pattern, substring, or comma-separated JSON keys required in the response'
                  }
                  placeholder={
                    validationMode === 'json_keys'
                      ? 'cpu, gpu, tdp_watts'
                      : validationMode === 'non_empty'
                        ? '20'
                        : lang === 'it'
                          ? 'Pattern / chiavi attese...'
                          : 'Pattern / expected keys...'
                  }
                  className="sm:col-span-8 bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-slate-200 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="pt-2 border-t border-slate-800/70 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-amber-400">
                    {lang === 'it' ? '2. Ground Truth Reference (Fattuale)' : '2. Ground Truth Reference (Factual)'}
                  </span>
                  <span className="text-[10px] font-mono text-slate-500">
                    {lang === 'it' ? 'Opzionale (se vuoto: unverified)' : 'Optional (empty = unverified)'}
                  </span>
                </div>
                <input
                  type="text"
                  value={groundTruthReference}
                  disabled={isRunning}
                  onChange={(e) => setGroundTruthReference(e.target.value)}
                  title={
                    lang === 'it'
                      ? 'Valore fattuale atteso per calcolare ECPC (energia per risposta corretta); se vuoto la risposta resta unverified'
                      : 'Expected factual ground truth required to compute ECPC (energy per correct response); empty keeps status unverified'
                  }
                  placeholder={
                    lang === 'it'
                      ? 'Risposta corretta di riferimento (necessaria per calcolare ECPC)...'
                      : 'Expected reference answer (required to calculate ECPC)...'
                  }
                  className="w-full bg-slate-900 border border-slate-700/80 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-slate-200 focus:outline-none focus:border-amber-400 placeholder-slate-600"
                />
              </div>
            </div>

            <div className="mt-4 pt-3 border-t border-slate-800/80 flex items-center justify-between gap-3">
              <div className="text-[11px] text-slate-400 font-mono">
                {executionTarget === 'cloud_model'
                  ? selectedModel.isEcoLogitsSimulation
                    ? `Simulazione EcoLogits (${selectedModel.cloudProviderId})`
                    : activeCloudProvider?.configured
                      ? `Cloud API Live (${selectedModel.cloudProviderId})`
                      : 'Cloud API Key (.env) Required'
                  : serverConfig.isConnected
                    ? `Ollama Live ${serverConfig.sensorBridgeConnected ? '+ Physical Meter' : '(Modelled W)'}`
                    : 'Local Physics Simulator'}
              </div>

              <button
                onClick={handleStartBenchmark}
                disabled={isRunning || !promptText.trim()}
                title={
                  executionTarget === 'cloud_model'
                    ? lang === 'it'
                      ? 'Avvia chiamata Cloud / simulazione EcoLogits e calcola stime datacenter (C5) + rete opzionale'
                      : 'Run Cloud proxy call / EcoLogits simulation and compute datacenter (C5) + optional WAN estimates'
                    : lang === 'it'
                      ? 'Esegue sequenza completa: baseline Pre → eventuali Cold-Load/Warm-up → Prefill/Decode → Teardown → baseline Post'
                      : 'Runs full lifecycle: Pre baseline → optional Cold-Load/Warm-up → Prefill/Decode → Teardown → Post baseline'
                }
                className={`flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs sm:text-sm font-bold shadow-lg transition-all ${
                  isRunning
                    ? 'bg-amber-500 text-slate-950 cursor-not-allowed animate-pulse'
                    : executionTarget === 'cloud_model'
                      ? 'bg-purple-500 hover:bg-purple-400 text-slate-950 shadow-purple-500/20'
                      : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-emerald-500/20'
                }`}
              >
                {isRunning ? (
                  <>
                    <Square className="w-4 h-4 fill-slate-950 animate-spin" />
                    {t.bench.running}
                  </>
                ) : (
                  <>
                    <Play className="w-4 h-4 fill-slate-950" />
                    {t.bench.runBenchmark}
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Physical Spec Callout Box */}
          <div className="bg-slate-900/60 border border-slate-800/80 rounded-2xl p-4 text-xs space-y-2">
            <div className="flex items-center justify-between font-bold text-slate-300">
              <span className="flex items-center gap-1.5">
                <Zap className="w-3.5 h-3.5 text-amber-400" />
                {lang === 'it' ? 'Invarianti Metrologiche & Quality Gate' : 'Metrological Invariants & Quality Gate'}
              </span>
              <span className="text-[11px] text-slate-400 font-mono">5 → 3 Gate</span>
            </div>
            <p className="text-slate-400 leading-relaxed text-[11px]">
              {executionTarget === 'cloud_model' ? (
                lang === 'it'
                  ? 'Le chiamate Cloud vengono eseguite lato server con isolamento rigoroso: energia datacenter (cloud_server) e traffico WAN (network_nic) non vengono mai sommate all\'energia locale.'
                  : 'Cloud inference runs through the server-side proxy with strict domain separation: datacenter C5 (cloud_server) and WAN transport (network_nic) are never summed with local host counters.'
              ) : lang === 'it' ? (
                <>L&apos;energia lorda (~{expectedDecodeWatts}W decodifica, ~{expectedPrefillWatts}W prefill) viene confrontata con la baseline per derivare <strong className="text-emerald-400">E_inc firmato</strong> e 5 stati <code>raw_status</code> mappati su 3 badge UI.</>
              ) : (
                <>Gross energy (~{expectedDecodeWatts}W decode, ~{expectedPrefillWatts}W prefill) is paired with baseline blocks to derive <strong className="text-emerald-400">signed E_inc</strong> and 5 granular <code>raw_status</code> states mapped to 3 UI badges.</>
              )}
            </p>
          </div>
        </div>

        {/* Right Column: Live Telemetry & Output */}
        <div className="lg:col-span-7 space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 tabular-nums">
            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5 shadow-lg">
              <div className="flex items-center justify-between text-slate-400 text-xs mb-1">
                <span className="font-semibold uppercase tracking-wider">{t.bench.realtimePower}</span>
                <Zap className="w-3.5 h-3.5 text-amber-400" />
              </div>
              <div className="flex items-baseline gap-1.5">
                <span className={`text-2xl sm:text-3xl font-black font-mono tracking-tight ${isRunning ? 'text-amber-400' : 'text-slate-100'}`}>
                  {currentWatts}
                </span>
                <span className="text-xs font-bold text-slate-400">W</span>
              </div>
              <div className="mt-2 w-full bg-slate-950 rounded-full h-1.5 overflow-hidden">
                <div
                  className="bg-gradient-to-r from-emerald-500 via-amber-400 to-rose-500 h-full transition-all duration-300"
                  style={{ width: `${Math.min(100, (currentWatts / selectedHardware.maxComputeWatts) * 100)}%` }}
                />
              </div>
              <div className="mt-1 flex justify-between text-[10px] text-slate-400 font-mono">
                <span>{selectedHardware.idleWatts}W idle</span>
                <span>{selectedHardware.maxComputeWatts}W max</span>
              </div>
            </div>

            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5 shadow-lg">
              <div className="flex items-center justify-between text-slate-400 text-xs mb-1">
                <span className="font-semibold uppercase tracking-wider">{t.bench.tokensSec}</span>
                <Gauge className="w-3.5 h-3.5 text-teal-400" />
              </div>
              <div className="flex items-baseline gap-1.5">
                <span className="text-2xl sm:text-3xl font-black font-mono tracking-tight text-teal-400">
                  {lastResult ? lastResult.tokensPerSecond : speeds.genTokensPerSec}
                </span>
                <span className="text-xs font-bold text-slate-400">tok/s</span>
              </div>
              <p className="mt-2 text-[10px] text-slate-400 font-mono">
                {phase.toUpperCase()}
              </p>
            </div>

            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5 shadow-lg">
              <div className="flex items-center justify-between text-slate-400 text-xs mb-1">
                <span className="font-semibold uppercase tracking-wider">{t.bench.totalEnergy}</span>
                <Flame className="w-3.5 h-3.5 text-rose-400" />
              </div>
              <div className="flex items-baseline gap-1.5">
                <span className="text-2xl sm:text-3xl font-black font-mono tracking-tight text-rose-400">
                  {lastResult ? (lastResult.totalJoules !== null ? lastResult.totalJoules : 'UNAVAILABLE') : (tokensCount > 0 ? (currentWatts * 0.2 * tokensCount / 10).toFixed(1) : '0.00')}
                </span>
                {(!lastResult || lastResult.totalJoules !== null) && <span className="text-xs font-bold text-slate-400">J</span>}
              </div>
              <p className="mt-2 text-[10px] text-slate-400 font-mono">
                {lastResult
                  ? lastResult.incrementalJoules !== null
                    ? (
                      <>
                        {`E_inc: ${lastResult.incrementalJoules >= 0 ? '+' : ''}${lastResult.incrementalJoules} J`}
                        {(lastResult.qualityBadge !== 'VALID' || lastResult.baselineEvidence?.isStable === false) && (
                          <span className="ml-1.5 text-amber-400 font-bold">
                            ⚠ {lang === 'it' ? 'instabile' : 'unstable'}
                          </span>
                        )}
                      </>
                    )
                    : `Domain: ${lastResult.grossEnergy.domain}`
                  : 'Awaiting finish'}
              </p>
            </div>

            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5 shadow-lg">
              <div className="flex items-center justify-between text-slate-400 text-xs mb-1">
                <span className="font-semibold uppercase tracking-wider">{t.bench.carbonCost}</span>
                <Leaf className="w-3.5 h-3.5 text-emerald-400" />
              </div>
              <div className="flex items-baseline gap-1.5">
                <span className="text-2xl sm:text-3xl font-black font-mono tracking-tight text-emerald-400">
                  {lastResult ? (lastResult.co2Grams !== null ? `${(lastResult.co2Grams * 1000).toFixed(2)}` : 'N/A') : '0.00'}
                </span>
                {(!lastResult || lastResult.co2Grams !== null) && <span className="text-xs font-bold text-slate-400">mg CO2</span>}
              </div>
              <p className="mt-2 text-[10px] text-slate-400 font-mono">
                {lastResult ? (lastResult.cost !== null ? `${selectedRegion.currencySymbol}${(lastResult.cost * 100).toFixed(4)} ¢` : 'Energy N/A') : `${selectedRegion.currencySymbol}0.000 ¢`}
              </p>
            </div>
          </div>

          {/* Power Curve Graph */}
          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 shadow-xl">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-300">
                  {lang === 'it' ? 'Curva di Potenza (20 Hz Target)' : 'Electrical Power Curve (20 Hz Target)'}
                </span>
                <span className={`text-[10px] px-2 py-0.5 rounded border font-mono ${getPowerColor(currentWatts)}`}>
                  {phase.toUpperCase()}
                </span>
              </div>
              <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                {powerPoints.length} ticks
              </span>
            </div>

            <div className="h-28 w-full bg-slate-950/90 rounded-xl p-2 border border-slate-800/80 relative flex items-end">
              {powerPoints.length > 1 ? (
                <svg className="w-full h-full overflow-visible" preserveAspectRatio="none" viewBox="0 0 100 100">
                  <defs>
                    <linearGradient id="powerGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#10b981" stopOpacity="0.4" />
                      <stop offset="100%" stopColor="#10b981" stopOpacity="0.0" />
                    </linearGradient>
                  </defs>
                  <line x1="0" y1="25" x2="100" y2="25" stroke="#1e293b" strokeDasharray="2,2" strokeWidth="0.5" />
                  <line x1="0" y1="50" x2="100" y2="50" stroke="#1e293b" strokeDasharray="2,2" strokeWidth="0.5" />
                  <line x1="0" y1="75" x2="100" y2="75" stroke="#1e293b" strokeDasharray="2,2" strokeWidth="0.5" />
                  {(() => {
                    const maxW = Math.max(selectedHardware.maxComputeWatts, ...powerPoints.map(p => p.watts));
                    const phaseBandFill: Record<string, string> = {
                      cold_load: 'rgba(99, 102, 241, 0.16)',
                      warmup: 'rgba(217, 119, 6, 0.16)',
                      warm_up: 'rgba(217, 119, 6, 0.16)',
                      prefill: 'rgba(6, 182, 212, 0.16)',
                      prefilling: 'rgba(6, 182, 212, 0.16)',
                      decode: 'rgba(16, 185, 129, 0.10)',
                      decoding: 'rgba(16, 185, 129, 0.10)',
                      teardown: 'rgba(148, 163, 184, 0.16)'
                    };
                    const phaseBandStroke: Record<string, string> = {
                      cold_load: '#6366F1',
                      warmup: '#D97706',
                      warm_up: '#D97706',
                      prefill: '#06B6D4',
                      prefilling: '#06B6D4',
                      decode: '#10B981',
                      decoding: '#10B981',
                      teardown: '#94A3B8'
                    };
                    const bands: { x1: number; x2: number; phase: string }[] = [];
                    for (let i = 0; i < powerPoints.length; i++) {
                      const ph = powerPoints[i].phase || 'decoding';
                      const x = (i / (powerPoints.length - 1)) * 100;
                      const prevBand = bands[bands.length - 1];
                      if (prevBand && prevBand.phase === ph) {
                        prevBand.x2 = x;
                      } else {
                        if (prevBand) prevBand.x2 = x;
                        bands.push({ x1: x, x2: x, phase: ph });
                      }
                    }
                    const points = powerPoints.map((p, i) => {
                      const x = (i / (powerPoints.length - 1)) * 100;
                      const y = 100 - (p.watts / maxW) * 90;
                      return `${x},${y}`;
                    }).join(' ');
                    const areaPoints = `0,100 ${points} 100,100`;
                    return (
                      <>
                        {bands.map((b, idx) => (
                          <g key={`${b.phase}-${idx}`}>
                            <rect
                              x={b.x1}
                              y={0}
                              width={Math.max(0.5, b.x2 - b.x1)}
                              height={100}
                              fill={phaseBandFill[b.phase] || 'transparent'}
                            />
                            {idx > 0 && (
                              <line
                                x1={b.x1}
                                y1={0}
                                x2={b.x1}
                                y2={100}
                                stroke={phaseBandStroke[b.phase] || '#475569'}
                                strokeWidth="0.6"
                                strokeDasharray="2,2"
                              />
                            )}
                          </g>
                        ))}
                        <polygon points={areaPoints} fill="url(#powerGrad)" />
                        <polyline points={points} fill="none" stroke="#10b981" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                      </>
                    );
                  })()}
                </svg>
              ) : (
                <div className="w-full h-full flex items-center justify-center text-xs text-slate-500 font-mono">
                  {lang === 'it' ? 'In attesa di avvio sessione...' : 'Awaiting session start...'}
                </div>
              )}
            </div>
          </div>

          {/* Streaming Output Box */}
          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 shadow-xl">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                {lang === 'it' ? 'Risposta del Modello' : 'Model Output Stream'}
              </span>
              <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                {tokensCount} tokens
              </span>
            </div>

            <div className="bg-slate-950 border border-slate-800/80 rounded-xl p-4 min-h-[140px] max-h-[260px] overflow-y-auto">
              {streamedText ? (
                renderResponseText(streamedText)
              ) : (
                <div className="text-xs text-slate-500 italic flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-slate-600" />
                  {lang === 'it' ? 'I token generati appariranno qui con gli stimandi energetici.' : 'Generated tokens will appear here alongside typed energy estimands.'}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Typed Estimands & Quality Gate Scorecard */}
      {lastResult && (
        <div className="bg-gradient-to-b from-slate-900 to-slate-950 border border-emerald-500/30 rounded-2xl p-6 shadow-2xl space-y-6">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-slate-800/80 pb-4">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                {(() => {
                  const effectiveRaw = resolveEffectiveRunQualityStatus(lastResult);
                  const desc = getQualityDisplayDescriptor(effectiveRaw, lang, {
                    domain: lastResult.grossEnergy?.domain,
                    method: lastResult.grossEnergy?.method,
                    isSimulated: lastResult.isSimulated
                  });
                  return (
                    <>
                      <span className={`px-2.5 py-1 rounded-lg border font-extrabold text-xs whitespace-nowrap shrink-0 ${desc.pillClass}`}>
                        {desc.qualityLabel}
                      </span>
                      <span className="px-2 py-0.5 rounded-lg border border-slate-700 bg-slate-900 text-slate-300 font-semibold text-[11px] whitespace-nowrap shrink-0">
                        {lang === 'it' ? 'Provenienza:' : 'Provenance:'} {desc.provenanceLabel}
                      </span>
                      <span className={`px-2 py-0.5 rounded border font-mono text-[11px] ${getRawStatusClass(effectiveRaw)}`}>
                        raw_status: {effectiveRaw}
                      </span>
                    </>
                  );
                })()}
                <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[11px]">
                  {lastResult.runId}
                </span>
                <h3 className="text-lg font-bold text-white">
                  {lastResult.modelName}
                </h3>
              </div>
              <p className="text-xs text-slate-400 mt-1">
                {lastResult.hardware.name} • {lastResult.sourceMode} •{' '}
                {lastResult.protocolRecord.baselineProtocol === 'baseline_v2'
                  ? 'Baseline Bilanciata'
                  : lastResult.protocolRecord.baselineProtocol}
                {savedFileMsg && (
                  <span className="ml-2 text-emerald-400 font-mono inline-flex items-center gap-1">
                    <Save className="w-3 h-3" /> {savedFileMsg}
                  </span>
                )}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={handleExportSingleCsv}
                title={lang === 'it' ? 'Scarica la riga CSV canonica con metriche, qualità e soglie Gate applicate' : 'Download canonical CSV row including metrics, quality gate, and thresholds'}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-300 text-xs font-semibold border border-slate-700/60 transition-all"
              >
                CSV
              </button>
              <button
                onClick={handleCopyResult}
                title={lang === 'it' ? 'Copia negli appunti il record JSON completo del benchmark' : 'Copy full benchmark JSON record to clipboard'}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold border border-slate-700/60 transition-all"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copied JSON' : 'JSON'}
              </button>
              <button
                onClick={onOpenResultsViewer}
                title={lang === 'it' ? 'Apri la pagina Archivio Report per ispezionare grafici e file salvati su disco' : 'Open Results Page to inspect charts and saved files on disk'}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-xs font-bold border border-emerald-500/30 transition-all"
              >
                <FileBarChart2 className="w-3.5 h-3.5" />
                {lang === 'it' ? 'Apri Pagina Report' : 'Open Results Page'}
              </button>
            </div>
          </div>

          {/* Multi-Tiered Evaluation Scorecard: Compliance vs Correctness vs Similarity vs ECPC */}
          {lastResult.evaluation && (
            <div className={`border rounded-xl p-4 text-xs space-y-3 ${
              lastResult.evaluation.correctnessVerdict === 'correct'
                ? 'bg-emerald-950/20 border-emerald-500/40'
                : lastResult.evaluation.correctnessVerdict === 'incorrect'
                  ? 'bg-rose-950/20 border-rose-500/40'
                  : 'bg-slate-900/90 border-slate-700/60'
            }`}>
              {/* Pillar 1 & 2: Compliance vs Correctness */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pb-3 border-b border-slate-800/80">
                {/* Structural Compliance Pillar */}
                <div className="bg-slate-950/70 p-3 rounded-lg border border-slate-800 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      {lang === 'it' ? 'Conformità Strutturale' : 'Structural Compliance'}
                    </span>
                    <span className={`px-2 py-0.5 rounded font-mono font-bold text-[10px] border ${
                      lastResult.evaluation.complianceStatus === 'pass'
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                        : lastResult.evaluation.complianceStatus === 'fail'
                          ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                          : 'bg-slate-800 text-slate-300 border-slate-700'
                    }`}>
                      {lastResult.evaluation.complianceStatus === 'pass'
                        ? 'PASS'
                        : lastResult.evaluation.complianceStatus === 'fail'
                          ? 'FAIL'
                          : 'NOT_EVALUATED'}
                    </span>
                  </div>
                  <p className="text-[11px] font-mono text-slate-300">
                    {lastResult.evaluation.complianceReason || lastResult.evaluation.validationReason}
                  </p>
                </div>

                {/* Factual Correctness Pillar */}
                <div className="bg-slate-950/70 p-3 rounded-lg border border-slate-800 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      {lang === 'it' ? 'Correttezza Fattuale' : 'Factual Correctness'}
                    </span>
                    <span className={`px-2 py-0.5 rounded font-mono font-bold text-[10px] border ${
                      lastResult.evaluation.correctnessVerdict === 'correct'
                        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                        : lastResult.evaluation.correctnessVerdict === 'incorrect'
                          ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                          : lastResult.evaluation.correctnessVerdict === 'unverified'
                            ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                            : 'bg-slate-800 text-slate-300 border-slate-700'
                    }`}>
                      {lastResult.evaluation.correctnessVerdict === 'correct'
                        ? 'CORRECT'
                        : lastResult.evaluation.correctnessVerdict === 'incorrect'
                          ? 'INCORRECT'
                          : lastResult.evaluation.correctnessVerdict === 'unverified'
                            ? 'UNVERIFIED'
                            : 'INDETERMINATE'}
                    </span>
                  </div>
                  <p className="text-[11px] font-mono text-slate-300">
                    {lastResult.evaluation.correctnessReason || 'No ground truth reference provided'}
                  </p>
                </div>
              </div>

              {/* Auxiliary Pillar: Lexical Overlap Score */}
              {lastResult.evaluation.lexicalOverlapScore !== undefined && lastResult.evaluation.lexicalOverlapScore !== null && (
                <div className="flex items-center justify-between bg-slate-950/50 px-3 py-1.5 rounded-lg border border-slate-800/80 text-[11px]">
                  <span className="text-slate-400">
                    {lang === 'it'
                      ? 'Sovrapposizione lessicale (Token Set Overlap):'
                      : 'Lexical overlap with reference (token_set_overlap):'}
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-bold text-teal-300">
                      {(lastResult.evaluation.lexicalOverlapScore * 100).toFixed(0)}%
                    </span>
                    <span className="text-[10px] text-slate-500 italic">
                      ({lang === 'it' ? 'indicatore lessicale separato, non prova di correttezza' : 'lexical indicator only, not proof of correctness'})
                    </span>
                  </div>
                </div>
              )}

              {/* Energy Metrics Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 tabular-nums">
                {(() => {
                  const isUnstableRun =
                    lastResult.qualityBadge !== 'VALID' || lastResult.baselineEvidence?.isStable === false;
                  const displayEcpcGross =
                    lastResult.evaluation.ecpcGrossJ ??
                    lastResult.evaluation.ecpcJ ??
                    (lastResult.evaluation.correctnessVerdict === 'correct' && lastResult.totalJoules !== null
                      ? lastResult.totalJoules
                      : null);
                  const displayEcpcInc =
                    lastResult.evaluation.ecpcIncrementalJ ??
                    (lastResult.evaluation.correctnessVerdict === 'correct' && lastResult.incrementalJoules !== null
                      ? lastResult.incrementalJoules
                      : null);
                  return (
                    <div
                      className={`bg-slate-950/80 border rounded-lg p-3 ${
                        isUnstableRun && displayEcpcGross !== null ? 'border-amber-500/40' : 'border-slate-800'
                      }`}
                      title={
                        lang === 'it'
                          ? 'Energy Cost Per Correct Response: Joule necessari per ottenere una risposta fattualmente corretta (mostrato con avviso anche se baseline instabile)'
                          : 'Energy Cost Per Correct Response: Joules required for one factually correct answer (shown with warning even if baseline is unstable)'
                      }
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[10px] font-bold uppercase text-emerald-400 block">
                          ECPC (Gross / Incremental)
                        </span>
                        {isUnstableRun && displayEcpcGross !== null && (
                          <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 font-mono font-bold">
                            ⚠ {lang === 'it' ? 'INSTABILE' : 'UNSTABLE'}
                          </span>
                        )}
                      </div>
                      <span className={`text-lg font-black font-mono mt-0.5 block ${isUnstableRun && displayEcpcGross !== null ? 'text-amber-300' : 'text-white'}`}>
                        {displayEcpcGross !== null ? `${displayEcpcGross} J` : 'UNDEFINED'}
                      </span>
                      <span className="text-[10px] text-slate-400 font-mono">
                        {lastResult.evaluation.correctnessVerdict === 'correct'
                          ? `1 corretta — E_inc: ${displayEcpcInc !== null ? `${displayEcpcInc} J` : 'N/A'}${isUnstableRun ? ' (⚠ baseline instabile)' : ''}`
                          : lastResult.evaluation.correctnessVerdict === 'unverified'
                            ? 'Indefinito: risposta unverified (mai 0 J)'
                            : 'Indefinito su risposta errata'}
                      </span>
                    </div>
                  );
                })()}

                <div
                  className="bg-slate-950/80 border border-slate-800 rounded-lg p-3"
                  title={
                    lang === 'it'
                      ? 'Joule per token di output calcolati esclusivamente sulle risposte verificate come corrette'
                      : 'Joules per generated output token computed exclusively over verified correct responses'
                  }
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-bold uppercase text-teal-400 block">
                      J/tok (Correct Resp.)
                    </span>
                    <span className="text-[9px] px-1 rounded bg-teal-500/10 text-teal-400 font-mono">
                      {lang === 'it' ? 'Euristica' : 'Heuristic'}
                    </span>
                  </div>
                  {(() => {
                    const displayJPerTok =
                      lastResult.evaluation.energyPerOutputTokenCorrectResponsesJ ??
                      (lastResult.evaluation.correctnessVerdict === 'correct' &&
                      lastResult.totalJoules !== null &&
                      Number.isFinite(lastResult.totalJoules) &&
                      lastResult.completionTokens > 0
                        ? Number((lastResult.totalJoules / lastResult.completionTokens).toFixed(4))
                        : null);
                    return (
                      <>
                        <span className="text-lg font-black font-mono text-teal-300 mt-0.5 block">
                          {displayJPerTok !== null ? `${displayJPerTok} J/tok` : 'UNDEFINED'}
                        </span>
                        <span className="text-[10px] text-slate-400 font-mono">
                          {lastResult.evaluation.correctnessVerdict === 'correct'
                            ? `${lastResult.completionTokens} token generati`
                            : 'Non applicabile senza verifica'}
                        </span>
                      </>
                    );
                  })()}
                </div>

                <div
                  className="bg-slate-950/80 border border-slate-800 rounded-lg p-3"
                  title={
                    lang === 'it'
                      ? 'Costo energetico isolato del valutatore/giudice; registrato separatamente e mai incluso nell’ECPC del modello'
                      : 'Isolated energy cost of the verifier/judge; logged separately and never added into model ECPC'
                  }
                >
                  <span className="text-[10px] font-bold uppercase text-purple-300 block">
                    Isolated Judge Energy
                  </span>
                  <span className="text-lg font-black font-mono text-purple-300 mt-0.5 block">
                    {lastResult.evaluation.judgeEnergyJ !== null ? `${lastResult.evaluation.judgeEnergyJ.toFixed(3)} J` : 'N/A'}
                  </span>
                  <span className="text-[10px] text-slate-400 font-mono">
                    Deterministico locale • Mai in ECPC
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Quality Gate Diagnostics (SNR, Drift %, CV %, Reasons) */}
          {lastResult.qualityMetrics && (
            <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-4 text-xs space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-slate-200 flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  Quality Gate Diagnostics
                </span>
                <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-slate-300 tabular-nums">
                  <span
                    title={
                      lang === 'it'
                        ? 'Rapporto Segnale/Rumore dell’energia incrementale netta rispetto al rumore termico della baseline'
                        : 'Signal-to-Noise Ratio of net incremental energy against idle baseline fluctuations'
                    }
                  >
                    SNR: <strong>{lastResult.qualityMetrics.snr ?? 'N/A'}</strong>
                  </span>
                  <span
                    title={
                      lang === 'it'
                        ? 'Variazione % tra baseline pre-run e post-run: rileva derive termiche o processi apparsi in background'
                        : 'Percentage drift between pre-run and post-run baseline: detects thermal drift or background interference'
                    }
                  >
                    Drift: <strong>{lastResult.qualityMetrics.driftPercent !== null ? `${lastResult.qualityMetrics.driftPercent}%` : 'N/A'}</strong>
                    {lastResult.qualityMetrics.gateThresholds && (
                      <span className="text-slate-500 ml-1">(≤{lastResult.qualityMetrics.gateThresholds.validMaxDriftPercent}%)</span>
                    )}
                  </span>
                  <span
                    title={
                      lang === 'it'
                        ? 'Coefficiente di variazione % della potenza durante le finestre di baseline'
                        : 'Coefficient of variation (%) of power samples during baseline windows'
                    }
                  >
                    CV: <strong>{lastResult.qualityMetrics.cvPercent !== null ? `${lastResult.qualityMetrics.cvPercent}%` : 'N/A'}</strong>
                    {lastResult.qualityMetrics.gateThresholds && (
                      <span className="text-slate-500 ml-1">(≤{lastResult.qualityMetrics.gateThresholds.validMaxCvPercent}%)</span>
                    )}
                  </span>
                  {lastResult.qualityMetrics.gateThresholds && (
                    <span className="text-[10px] text-slate-400">
                      · Gate: {lastResult.qualityMetrics.gateThresholds.preset}
                    </span>
                  )}
                </div>
              </div>
              {(() => {
                const visibleReasons = filterUiQualityReasons(lastResult.qualityMetrics.reasons);
                return visibleReasons.length > 0 ? (
                  <ul className="text-[11px] text-slate-400 font-mono space-y-0.5">
                    {visibleReasons.map((r, i) => (
                      <li key={i}>• {r}</li>
                    ))}
                  </ul>
                ) : null;
              })()}
            </div>
          )}

          {/* Typed Estimands Boundary Matrix */}
          <div>
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-3 flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-emerald-400" />
              {lang === 'it' ? 'Stimandi Energetici Tipizzati (Domini Separati — Mai Sommati)' : 'Typed Energy Estimands (Strict Domain Boundaries — Never Summed)'}
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs tabular-nums">
              <div
                className="bg-slate-950/80 border border-slate-800 p-3.5 rounded-xl"
                title={
                  lang === 'it'
                    ? 'Energia totale lorda misurata sul dominio hardware attivo durante l’esecuzione (senza sottrarre l’idle)'
                    : 'Gross total energy measured on the active hardware domain during execution (before baseline subtraction)'
                }
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[10px] font-bold uppercase text-rose-400">E_totale</span>
                  <span className="text-[10px] font-mono text-slate-500">{lastResult.grossEnergy.domain}</span>
                </div>
                <span className="text-xl font-bold font-mono text-white block">
                  {typeof lastResult.grossEnergy.joules === 'number' ? lastResult.grossEnergy.joules.toFixed(2) : (lastResult.grossEnergy.joules ?? 'UNAVAILABLE')} J
                </span>
                <span className="text-[10px] text-slate-400 font-mono block">
                  ±{lastResult.grossEnergy.uncertaintyJ ?? 'N/A'} J • {lastResult.grossEnergy.uncertaintySemantics || lastResult.grossEnergy.method}
                </span>
                <span className="text-[10px] text-slate-500 font-mono block mt-0.5">
                  J/tot: {lastResult.joulesPerTotalToken !== null && lastResult.joulesPerTotalToken !== undefined ? lastResult.joulesPerTotalToken.toFixed(4) : 'N/A'} • J/out:{' '}
                  {lastResult.joulesPerOutputToken !== null && lastResult.joulesPerOutputToken !== undefined ? lastResult.joulesPerOutputToken.toFixed(4) : 'N/A'}
                </span>
              </div>

              <div
                className={`bg-slate-950/80 border p-3.5 rounded-xl ${
                  lastResult.incrementalEnergy.joules !== null &&
                  (lastResult.incrementalEnergy.status !== 'VALID' || lastResult.baselineEvidence?.isStable === false)
                    ? 'border-amber-500/40'
                    : 'border-slate-800'
                }`}
                title={
                  lang === 'it'
                    ? 'Energia incrementale netta firmata (E_totale - E_baseline): sempre mostrata anche se instabile, con avviso esplicito'
                    : 'Signed net incremental energy (E_gross - E_baseline): always shown even when unstable, with explicit warning'
                }
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[10px] font-bold uppercase text-emerald-400">E_netta</span>
                  <span className="text-[10px] font-mono text-slate-400">{lastResult.incrementalEnergy.status}</span>
                </div>
                <span className={`text-xl font-bold font-mono block ${(lastResult.incrementalEnergy.joules ?? 0) < 0 ? 'text-amber-400' : 'text-emerald-300'}`}>
                  {lastResult.incrementalEnergy.joules !== null
                    ? `${lastResult.incrementalEnergy.joules >= 0 ? '+' : ''}${typeof lastResult.incrementalEnergy.joules === 'number' ? lastResult.incrementalEnergy.joules.toFixed(2) : lastResult.incrementalEnergy.joules} J`
                    : 'N/A (Cloud)'}
                </span>
                {lastResult.incrementalEnergy.joules !== null &&
                  (lastResult.incrementalEnergy.status !== 'VALID' || lastResult.baselineEvidence?.isStable === false) && (
                    <span className="text-[10px] text-amber-300 font-mono font-bold block mt-0.5">
                      ⚠ {lang === 'it' ? 'Valore instabile (baseline con deriva/varianza)' : 'Unstable value (baseline drift/variance)'}
                    </span>
                  )}
                <span className="text-[10px] text-slate-400 font-mono block">
                  {lastResult.incrementalEnergy.joules !== null
                    ? `GUM k=1: ${lastResult.incrementalEnergy.standardUncertaintyJ !== null && lastResult.incrementalEnergy.standardUncertaintyJ !== undefined ? `±${lastResult.incrementalEnergy.standardUncertaintyJ} J` : 'N/A (non qualif.)'}`
                    : 'Remote server'}
                </span>
                {lastResult.incrementalEnergy.partialBaselineConservativeBoundJ !== null &&
                  lastResult.incrementalEnergy.partialBaselineConservativeBoundJ !== undefined && (
                    <span className="text-[10px] text-amber-300/80 font-mono block mt-0.5">
                      Bound parziale baseline: ±{lastResult.incrementalEnergy.partialBaselineConservativeBoundJ} J (non totale)
                    </span>
                  )}
              </div>

              {lastResult.executionTarget === 'cloud_model' || lastResult.networkEnergy ? (
                <div
                  className="bg-slate-950/80 border border-teal-500/30 p-3.5 rounded-xl"
                  title={
                    lang === 'it'
                      ? 'Energia modellata del trasferimento rete WAN basata sui byte HTTP/SSE; mantenuta separata dal datacenter C5'
                      : 'Modelled WAN network transfer energy from HTTP/SSE byte volume; kept strictly separate from datacenter C5 energy'
                  }
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[10px] font-bold uppercase text-teal-300 flex items-center gap-1">
                      <Wifi className="w-3 h-3" /> Network WAN
                    </span>
                    <span className="text-[10px] font-mono text-teal-400">
                      {lastResult.networkEnergy ? lastResult.networkEnergy.domain : 'excluded'}
                    </span>
                  </div>
                  <span className="text-xl font-bold font-mono text-teal-300 block">
                    {lastResult.networkEnergy && lastResult.networkEnergy.joules !== null
                      ? `${lastResult.networkEnergy.joules} J`
                      : 'N/A (non stimata)'}
                  </span>
                  {lastResult.networkEnergy ? (
                    <div className="space-y-0.5 mt-0.5">
                      <span className="text-[10px] text-amber-300 font-mono block font-semibold">
                        Modello, non validato su hardware (qualifiedForGum = false)
                      </span>
                      <span className="text-[10px] text-slate-400 font-mono block">
                        {lastResult.networkEnergy.networkProfile?.profileId || lastResult.networkEnergy.method}
                        {lastResult.networkEnergy.networkProfile?.doi ? ` • DOI ${lastResult.networkEnergy.networkProfile.doi}` : ''}
                      </span>
                      {lastResult.networkEnergy.networkProfile?.modelFamily === 'power_model' && (
                        <span className="text-[10px] text-teal-200/90 font-mono block">
                          Baseload: {lastResult.networkEnergy.networkProfile.baseloadEnergyJ} J + Dinamica:{' '}
                          {lastResult.networkEnergy.networkProfile.dynamicEnergyJ} J (R=
                          {lastResult.networkEnergy.networkProfile.effectiveBitrateMbps} Mbps)
                        </span>
                      )}
                      {lastResult.networkEnergy.networkProfile?.temporalStatus === 'historical_legacy' && (
                        <span className="text-[10px] text-amber-400 font-mono block font-semibold">
                          historical_legacy — profilo storico pre-2020
                        </span>
                      )}
                      {lastResult.networkEnergy.networkProfile?.technologySpecific === false && (
                        <span className="text-[10px] text-rose-300 font-mono block font-semibold">
                          Media globale mista (non isola fibra o mobile)
                        </span>
                      )}
                    </div>
                  ) : (
                    <span className="text-[10px] text-slate-400 font-mono block">
                      Esclusa dal perimetro (≠ 0 J fisici)
                    </span>
                  )}
                  {lastResult.httpByteAttribution && (
                    <span className="text-[10px] text-slate-400 font-mono block mt-1">
                      HTTP payload: {lastResult.httpByteAttribution.uncompressedHttpPayloadBytes} B
                      {lastResult.httpByteAttribution.compressedWireBytes !== null
                        ? ` (wire: ${lastResult.httpByteAttribution.compressedWireBytes} B)`
                        : ''}
                      {lastResult.httpByteAttribution.headerBytes !== null
                        ? ` • hdr: ${lastResult.httpByteAttribution.headerBytes} B`
                        : ''}
                      {lastResult.httpByteAttribution.sseFramingBytes > 0
                        ? ` • SSE: ${lastResult.httpByteAttribution.sseFramingBytes} B`
                        : ''}
                    </span>
                  )}
                </div>
              ) : (
                <div
                  className="bg-slate-950/80 border border-slate-800 p-3.5 rounded-xl"
                  title={
                    lang === 'it'
                      ? 'Quota energetica allocata ai processi PID target (disponibile solo su sistemi con telemetria per-processo)'
                      : 'Energy share allocated to target PID processes (available only when per-process attribution telemetry exists)'
                  }
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[10px] font-bold uppercase text-teal-400">AllocatedEnergy (PID)</span>
                    <span className="text-[10px] font-mono text-slate-500">allocated</span>
                  </div>
                  <span className="text-xl font-bold font-mono text-teal-300 block">
                    {lastResult.allocatedEnergy.joules ?? 'UNAVAILABLE'} J
                  </span>
                  <span className="text-[10px] text-slate-400 font-mono">
                    ±{lastResult.allocatedEnergy.uncertaintyJ ?? 'N/A'} J • {lastResult.allocatedEnergy.method}
                  </span>
                </div>
              )}

              <div
                className="bg-slate-950/80 border border-purple-500/30 p-3.5 rounded-xl"
                title={
                  lang === 'it'
                    ? 'Stima analitica/bibliografica del consumo lato datacenter remoto (Tier C5: EcoLogits o Roofline), mai misurata su questo PC'
                    : 'Analytical/literature estimate of remote datacenter energy (Tier C5: EcoLogits or Roofline), never measured physically on host'
                }
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[10px] font-bold uppercase text-purple-300 flex items-center gap-1">
                    <Cloud className="w-3 h-3" /> Cloud Server (Modelled)
                  </span>
                  <span className="text-[10px] font-mono text-purple-400">
                    {lastResult.cloudModelledEnergy?.tier || 'cloud_server'}
                  </span>
                </div>
                <span className="text-xl font-bold font-mono text-purple-300 block">
                  {lastResult.cloudModelledEnergy?.joules !== null && lastResult.cloudModelledEnergy?.joules !== undefined
                    ? `${lastResult.cloudModelledEnergy.joules} J`
                    : 'UNAVAILABLE'}
                </span>
                <span className="text-[10px] text-slate-400 font-mono block">
                  {lastResult.cloudModelledEnergy?.uncertaintyJ !== null && lastResult.cloudModelledEnergy?.uncertaintyJ !== undefined
                    ? `±${lastResult.cloudModelledEnergy.uncertaintyJ} J • `
                    : '±N/A • '}
                  {lastResult.cloudModelledEnergy?.uncertaintySemantics || lastResult.cloudModelledEnergy?.method || 'unavailable'}
                </span>
                {lastResult.cloudModelledEnergy?.itEnergyJ !== null &&
                  lastResult.cloudModelledEnergy?.itEnergyJ !== undefined && (
                    <span className="text-[10px] text-purple-200/90 font-mono block mt-0.5">
                      IT: {lastResult.cloudModelledEnergy.itEnergyJ} J + PUE Overhead:{' '}
                      {lastResult.cloudModelledEnergy.pueOverheadJ ?? 0} J (PUE {lastResult.cloudModelledEnergy.pue ?? '—'})
                    </span>
                  )}
                {lastResult.cloudModelledEnergy?.prefillEnergyJ !== null &&
                  lastResult.cloudModelledEnergy?.prefillEnergyJ !== undefined &&
                  lastResult.cloudModelledEnergy?.decodeEnergyJ !== null &&
                  lastResult.cloudModelledEnergy?.decodeEnergyJ !== undefined && (
                    <span className="text-[10px] text-slate-300 font-mono block">
                      Prefill: {lastResult.cloudModelledEnergy.prefillEnergyJ} J | Decode:{' '}
                      {lastResult.cloudModelledEnergy.decodeEnergyJ} J
                    </span>
                  )}
                {lastResult.cloudModelledEnergy?.rangeMinJ !== null &&
                  lastResult.cloudModelledEnergy?.rangeMinJ !== undefined &&
                  lastResult.cloudModelledEnergy?.rangeMaxJ !== null &&
                  lastResult.cloudModelledEnergy?.rangeMaxJ !== undefined && (
                    <span className="text-[10px] text-slate-400 font-mono block">
                      Range: [{lastResult.cloudModelledEnergy.rangeMinJ}, {lastResult.cloudModelledEnergy.rangeMaxJ}] J
                    </span>
                  )}
                {lastResult.cloudTiming && (
                  <span className="text-[10px] text-cyan-300/90 font-mono block">
                    {lastResult.cloudTiming.ttftE2eMs !== null
                      ? `TTFT E2E: ${lastResult.cloudTiming.ttftE2eMs} ms | `
                      : ''}
                    {lastResult.cloudTiming.decodeTpsStream !== null
                      ? `Decode: ${lastResult.cloudTiming.decodeTpsStream} tok/s`
                      : `Total: ${lastResult.cloudTiming.totalLatencyMs} ms`}
                  </span>
                )}
                {lastResult.cloudModelledEnergy?.unavailableReason && (
                  <span className="text-[10px] text-amber-300/90 font-mono block mt-0.5">
                    {lastResult.cloudModelledEnergy.unavailableReason}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Per-Phase Energy Breakdown */}
          <PhaseBreakdownPanel breakdown={lastResult.phaseBreakdown} lang={lang} />

          {/* Equivalencies */}
          {lastResult.equivalencies && (
            <div className="border-t border-slate-800/80 pt-4">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-3 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
                {t.bench.equivalencies}
              </h4>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs tabular-nums">
                <div className="flex items-center gap-3 bg-slate-950/60 p-3 rounded-xl border border-slate-800/60">
                  <div className="p-2 rounded-lg bg-blue-500/10 text-blue-400">
                    <Smartphone className="w-4 h-4" />
                  </div>
                  <div>
                    <span className="font-bold text-slate-200 block">{(lastResult.equivalencies.smartphoneCharges * 100).toFixed(2)}%</span>
                    <span className="text-[11px] text-slate-400">{lang === 'it' ? 'Ricarica telefono' : 'Phone charge'}</span>
                  </div>
                </div>
                <div className="flex items-center gap-3 bg-slate-950/60 p-3 rounded-xl border border-slate-800/60">
                  <div className="p-2 rounded-lg bg-emerald-500/10 text-emerald-400">
                    <Car className="w-4 h-4" />
                  </div>
                  <div>
                    <span className="font-bold text-slate-200 block">{lastResult.equivalencies.electricCarMeters} m</span>
                    <span className="text-[11px] text-slate-400">{lang === 'it' ? 'Auto elettrica' : 'EV distance'}</span>
                  </div>
                </div>
                <div className="flex items-center gap-3 bg-slate-950/60 p-3 rounded-xl border border-slate-800/60">
                  <div className="p-2 rounded-lg bg-teal-500/10 text-teal-400">
                    <Droplets className="w-4 h-4" />
                  </div>
                  <div>
                    <span className="font-bold text-slate-200 block">{lastResult.equivalencies.boiledWaterMl} ml</span>
                    <span className="text-[11px] text-slate-400">{lang === 'it' ? 'Acqua calda' : 'Water boiled'}</span>
                  </div>
                </div>
                <div className="flex items-center gap-3 bg-slate-950/60 p-3 rounded-xl border border-slate-800/60">
                  <div className="p-2 rounded-lg bg-amber-500/10 text-amber-400">
                    <Lightbulb className="w-4 h-4" />
                  </div>
                  <div>
                    <span className="font-bold text-slate-200 block">{lastResult.equivalencies.ledBulbMinutes} min</span>
                    <span className="text-[11px] text-slate-400">{lang === 'it' ? 'LED 9W' : '9W LED'}</span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
