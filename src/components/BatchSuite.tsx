import React, { useState, useRef, useMemo, useEffect } from 'react';
import {
  Layers,
  Play,
  CheckCircle2,
  Clock,
  Download,
  RefreshCw,
  ShieldAlert,
  Scale,
  XCircle,
  Plus,
  Trash2,
  Upload,
  FileCode2,
  Save,
  FileBarChart2,
  Lock,
  Copy,
  Filter,
  Network,
  CheckSquare,
  Square
} from 'lucide-react';
import {
  OllamaModelInfo,
  HardwareProfile,
  QuantizationLevel,
  CarbonGridRegion,
  Language,
  OllamaServerConfig,
  BenchmarkResult,
  TestSchemaSuite,
  TestTaskItem,
  SchemaValidationMode,
  SuiteDomainGroup,
  TaskDifficulty,
  TaskEvaluationMode,
  BayesianExperimentMode,
  CloudProviderInfo
} from '../types';
import { CLOUD_MODELS, ECOLOGITS_SIMULATION_MODELS } from '../data/models';
import { resolveQuantForModel } from '../data/quantization';
import { OllamaService } from '../services/ollamaService';
import { CloudEnvStatusPanel } from './CloudEnvStatusPanel';
import {
  ExecutionTerminal,
  type TerminalLogEntry,
  type TerminalProgressState
} from './ExecutionTerminal';
import {
  evaluateTaskOutcomeAsync,
  computeEcpcMetrics,
  computeEcpcDistributionStats,
  computeMaefBatchSummary,
  isRunEnergyEligible,
  ALGORITHM_VERSION,
  BASELINE_PROTOCOL_VERSION,
  VALIDATOR_VERSION,
  DetailedEvaluationResult,
  getQualityDisplayDescriptor,
  normalizeRawQualityStatus
} from '../utils/energyCalculator';
import { parseImportedBenchmarkDocument, inferDomainGroup } from '../utils/schemaImporter';

interface BatchSuiteProps {
  lang: Language;
  serverConfig: OllamaServerConfig;
  selectedModel: OllamaModelInfo;
  selectedHardware: HardwareProfile;
  selectedQuant: QuantizationLevel;
  selectedRegion: CarbonGridRegion;
  testSuites: TestSchemaSuite[];
  setTestSuites: React.Dispatch<React.SetStateAction<TestSchemaSuite[]>>;
  activeSuiteId: string;
  setActiveSuiteId: (id: string) => void;
  onSaveResult: (res: BenchmarkResult) => void;
  onOpenResultsViewer: () => void;
  cloudProviders?: CloudProviderInfo[];
  isCheckingCloudProviders?: boolean;
  onRefreshCloudProviders?: () => void;
}

interface EvaluatedBatchItem {
  task: TestTaskItem;
  result: BenchmarkResult;
  outcome: DetailedEvaluationResult;
  isCorrect: boolean;
  validationReason: string;
  judgeEnergyJ: number | null;
  ecpcJ: number | null;
  ecpcGrossJ: number | null;
  ecpcIncrementalJ: number | null;
  energyPerOutputTokenCorrectResponsesJ: number | null;
}

const DOMAIN_FILTERS: Array<{ id: SuiteDomainGroup; labelEn: string; labelIt: string }> = [
  { id: 'all', labelEn: 'All Suites', labelIt: 'Tutte le Suite' },
  { id: 'data', labelEn: 'Data & JSON', labelIt: 'Dati & JSON' },
  { id: 'reasoning', labelEn: 'Reasoning & Math', labelIt: 'Ragionamento & Math' },
  { id: 'coding', labelEn: 'Code Generation', labelIt: 'Codice Python' },
  { id: 'language', labelEn: 'Language & Text', labelIt: 'Lingua & Testo' },
  { id: 'instruction', labelEn: 'Instructions', labelIt: 'Istruzioni' },
  { id: 'knowledge', labelEn: 'Knowledge & Classif.', labelIt: 'Conoscenze & Classif.' },
  { id: 'bayesian', labelEn: 'Bayesian Network', labelIt: 'Reti Bayesiane (BN)' }
];

export const BatchSuite: React.FC<BatchSuiteProps> = ({
  lang,
  serverConfig,
  selectedModel,
  selectedHardware,
  selectedRegion,
  testSuites,
  setTestSuites,
  activeSuiteId,
  setActiveSuiteId,
  onSaveResult,
  onOpenResultsViewer,
  cloudProviders = [],
  isCheckingCloudProviders = false,
  onRefreshCloudProviders
}) => {
  const [selectedLocalIds, setSelectedLocalIds] = useState<string[]>([]);
  const [selectedCloudIds, setSelectedCloudIds] = useState<string[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [currentTaskIndex, setCurrentTaskIndex] = useState<number>(-1);
  const [enableIsolatedJudge, setEnableIsolatedJudge] = useState(true);
  const [evaluatedItems, setEvaluatedItems] = useState<EvaluatedBatchItem[]>([]);
  const [operationalFailures, setOperationalFailures] = useState<number>(0);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [importNotice, setImportNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [showSchemaEditor, setShowSchemaEditor] = useState(false);
  const [terminalLogs, setTerminalLogs] = useState<TerminalLogEntry[]>([]);
  const [suiteProgress, setSuiteProgress] = useState<TerminalProgressState | null>(null);
  const abortSuiteRef = useRef(false);

  const addLog = (level: TerminalLogEntry['level'], message: string, detail?: string) => {
    const timestamp =
      new Date().toTimeString().split(' ')[0] + '.' + String(Date.now() % 1000).padStart(3, '0');
    setTerminalLogs(prev => [
      ...prev,
      { id: Math.random().toString(36).slice(2, 9), timestamp, level, message, detail }
    ]);
  };

  // Library filters
  const [domainFilter, setDomainFilter] = useState<SuiteDomainGroup>('all');
  const [evalModeFilter, setEvalModeFilter] = useState<'all' | TaskEvaluationMode>('all');
  const [bayesianMode, setBayesianMode] = useState<BayesianExperimentMode>('bayesian_reasoning');

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // New task form state
  const [newTaskName, setNewTaskName] = useState('');
  const [newTaskCategory, setNewTaskCategory] = useState('Information Extraction');
  const [newTaskDifficulty, setNewTaskDifficulty] = useState<TaskDifficulty>('easy');
  const [newTaskPrompt, setNewTaskPrompt] = useState('');
  const [newTaskMode, setNewTaskMode] = useState<SchemaValidationMode>('json_keys');
  const [newTaskKeys, setNewTaskKeys] = useState('cpu, gpu, watts');
  const [newTaskRegex, setNewTaskRegex] = useState('');
  const [newTaskSubstring, setNewTaskSubstring] = useState('');
  const [newTaskExpected, setNewTaskExpected] = useState('');
  const [newTaskNumExpected, setNewTaskNumExpected] = useState('42');
  const [newTaskNumTol, setNewTaskNumTol] = useState('0.01');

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

  useEffect(() => {
    if (cloudProviders.length === 0) return;
    setSelectedCloudIds(prev => {
      const next = prev.filter(
        id =>
          ECOLOGITS_SIMULATION_MODELS.some(m => m.id === id) ||
          configuredLiveCloudModels.some(m => m.id === id)
      );
      return next.length === prev.length ? prev : next;
    });
  }, [cloudProviders.length, configuredLiveCloudModels]);

  const filteredSuites = useMemo(() => {
    return testSuites.filter((suite) => {
      if (domainFilter !== 'all') {
        const suiteDomain = suite.domainGroup || 'all';
        const hasTaskInDomain = suite.tasks.some(t => (t.domainGroup || inferDomainGroup(t.category)) === domainFilter);
        if (suiteDomain !== domainFilter && !hasTaskInDomain) return false;
      }
      if (evalModeFilter !== 'all') {
        const suiteMode = suite.evaluationMode || (suite.tasks.some(t => t.evaluationMode === evalModeFilter) ? evalModeFilter : undefined);
        const taskMatches = suite.tasks.some(t => t.evaluationMode === evalModeFilter);
        if (suiteMode !== evalModeFilter && !taskMatches) return false;
      }
      return true;
    });
  }, [testSuites, domainFilter, evalModeFilter]);

  const activeSuite = testSuites.find(s => s.id === activeSuiteId) || testSuites[0];
  const isSuiteStandardized = Boolean(activeSuite?.isStandardized);
  const isBayesianSuite =
    activeSuite?.domainGroup === 'bayesian' ||
    activeSuite?.tasks.some(t => t.validationMode === 'bayesian_distribution');

  const effectiveModels = useMemo(() => {
    const list: OllamaModelInfo[] = [];
    for (const id of selectedLocalIds) {
      const found = installedModels.find(m => m.id === id);
      if (found) list.push(found);
    }
    const cloudPool = [...configuredLiveCloudModels, ...ECOLOGITS_SIMULATION_MODELS];
    for (const id of selectedCloudIds) {
      const found = cloudPool.find(m => m.id === id);
      if (found) list.push(found);
    }
    if (list.length > 0) return list;
    if (
      selectedModel &&
      selectedModel.id !== 'local:none' &&
      (!selectedModel.isCloud ||
        selectedModel.isEcoLogitsSimulation ||
        (selectedModel.cloudProviderId && configuredProviderIds.has(selectedModel.cloudProviderId)))
    ) {
      return [selectedModel];
    }
    return [];
  }, [selectedLocalIds, selectedCloudIds, selectedModel, installedModels, configuredLiveCloudModels, configuredProviderIds]);

  const effectiveModel = effectiveModels[0] || selectedModel;

  const handleDuplicateAsCustom = (suite: TestSchemaSuite) => {
    const copyId = `custom-${suite.id}-${Date.now().toString(36)}`;
    const cloned: TestSchemaSuite = {
      ...suite,
      id: copyId,
      name: `${suite.name} (Custom Copy)`,
      createdAtUtc: new Date().toISOString(),
      isStandardized: false,
      tasks: suite.tasks.map(t => ({ ...t }))
    };
    setTestSuites(prev => [cloned, ...prev]);
    setActiveSuiteId(copyId);
    setEvaluatedItems([]);
    setShowSchemaEditor(true);
  };

  const handleAddTask = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTaskName.trim() || !newTaskPrompt.trim() || isSuiteStandardized) return;

    const category = newTaskCategory.trim() || 'Custom';
    const domainGroup = inferDomainGroup(category);
    const task: TestTaskItem = {
      id: `task-${Date.now().toString(36)}`,
      name: newTaskName.trim(),
      category,
      categoryIt: category,
      domainGroup,
      difficulty: newTaskDifficulty,
      evaluationMode:
        newTaskMode === 'numeric' ||
        newTaskMode === 'exact' ||
        newTaskMode === 'exact_normalized' ||
        newTaskMode === 'json_exact'
          ? 'ground_truth'
          : newTaskExpected.trim()
            ? 'ground_truth'
            : 'reference_free',
      prompt: newTaskPrompt.trim(),
      validationMode: newTaskMode,
      requiredJsonKeys:
        newTaskMode === 'json_keys'
          ? newTaskKeys.split(',').map(k => k.trim()).filter(Boolean)
          : undefined,
      regexPattern: newTaskMode === 'regex' ? newTaskRegex.trim() : undefined,
      regexFlags: newTaskMode === 'regex' ? '' : undefined,
      expectedSubstring: newTaskMode === 'substring' ? newTaskSubstring.trim() : undefined,
      expectedExact: newTaskMode === 'exact' || newTaskMode === 'exact_match' ? newTaskExpected.trim() : undefined,
      expectedGroundTruth:
        newTaskMode === 'exact' || newTaskMode === 'exact_normalized' || newTaskMode === 'regex'
          ? (newTaskExpected.trim() || undefined)
          : undefined,
      exactNormalizedSpec:
        newTaskMode === 'exact_normalized'
          ? { expected: newTaskExpected.trim(), normalization: ['trim', 'casefold', 'collapse_whitespace'] }
          : undefined,
      numericSpec:
        newTaskMode === 'numeric'
          ? {
              expected: Number(newTaskNumExpected) || 0,
              absoluteTolerance: Number(newTaskNumTol) || 0.01,
              relativeTolerance: 0
            }
          : undefined,
      jsonExactSpec:
        newTaskMode === 'json_exact'
          ? (() => {
              try {
                return { expected: JSON.parse(newTaskExpected), ignoreObjectKeyOrder: true, numericAbsoluteTolerance: 1e-6 };
              } catch {
                return { expected: {}, ignoreObjectKeyOrder: true };
              }
            })()
          : undefined,
      minLength: newTaskMode === 'non_empty' ? 20 : undefined
    };

    setTestSuites(prev =>
      prev.map(s => (s.id === activeSuite.id ? { ...s, tasks: [...s.tasks, task] } : s))
    );
    setNewTaskName('');
    setNewTaskPrompt('');
    setNewTaskExpected('');
  };

  const handleRemoveTask = (taskId: string) => {
    if (isSuiteStandardized || activeSuite.tasks.length <= 1) return;
    setTestSuites(prev =>
      prev.map(s =>
        s.id === activeSuite.id
          ? { ...s, tasks: s.tasks.filter(t => t.id !== taskId) }
          : s
      )
    );
  };

  const handleCreateEmptySuite = () => {
    const suiteId = `suite-${Date.now().toString(36)}`;
    const newSuite: TestSchemaSuite = {
      id: suiteId,
      name: `Custom Test Schema (${testSuites.length + 1})`,
      description: 'User-defined editable validation schema for paired LLM benchmarking',
      createdAtUtc: new Date().toISOString(),
      version: '1.0.0',
      isStandardized: false,
      evaluationMode: 'reference_free',
      tasks: [
        {
          id: `t-${Date.now().toString(36)}`,
          category: 'Structured Output',
          categoryIt: 'JSON Strutturato',
          domainGroup: 'data',
          difficulty: 'easy',
          evaluationMode: 'reference_free',
          name: 'Custom JSON Check',
          prompt: 'Output valid JSON containing keys: summary, confidence, domain.',
          validationMode: 'json_keys',
          requiredJsonKeys: ['summary', 'confidence', 'domain']
        }
      ]
    };
    setTestSuites(prev => [newSuite, ...prev]);
    setActiveSuiteId(suiteId);
    setEvaluatedItems([]);
    setShowSchemaEditor(true);
  };

  const handleImportSchemaFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportNotice(null);
    try {
      const text = await file.text();
      const importedSuite = parseImportedBenchmarkDocument(text, file.name);
      if (importedSuite && importedSuite.tasks.length > 0) {
        // Deduplicate ID if colliding with existing standardized suite
        const uniqueId = testSuites.some(s => s.id === importedSuite.id)
          ? `${importedSuite.id}-${Date.now().toString(36)}`
          : importedSuite.id;
        const readySuite: TestSchemaSuite = { ...importedSuite, id: uniqueId, isStandardized: false };
        setTestSuites(prev => [readySuite, ...prev]);
        setActiveSuiteId(uniqueId);
        setEvaluatedItems([]);
        setImportNotice({
          type: 'ok',
          text:
            lang === 'it'
              ? `Importata suite "${readySuite.name}" (${readySuite.tasks.length} task).`
              : `Imported suite "${readySuite.name}" (${readySuite.tasks.length} tasks).`
        });
      } else {
        setImportNotice({
          type: 'err',
          text: lang === 'it' ? 'Nessun task valido trovato nel file.' : 'No valid tasks found in imported file.'
        });
      }
    } catch (err) {
      setImportNotice({
        type: 'err',
        text: err instanceof Error ? `Import error: ${err.message}` : 'Malformed JSON/JSONL schema'
      });
    } finally {
      e.target.value = '';
    }
  };

  const handleExportSchemaSpec = () => {
    const exportSpec = {
      schema_format: 'casualwatt.custom_benchmark',
      schema_version: activeSuite.version || '1.0.0',
      schema_id: activeSuite.id,
      schema_name: activeSuite.name,
      description: activeSuite.description,
      tasks: activeSuite.tasks.map(t => ({
        task_id: t.id,
        category: t.category,
        difficulty: t.difficulty || 'easy',
        prompt: t.prompt,
        evaluation: {
          mode: t.evaluationMode || (t.expectedGroundTruth || t.expectedOutput !== undefined ? 'ground_truth' : 'reference_free'),
          validation:
            t.validationMode === 'code_execution' && t.codeExecutionSpec
              ? {
                  type: 'code_execution',
                  language: 'python',
                  entry_point: t.codeExecutionSpec.entryPoint,
                  tests: t.codeExecutionSpec.tests.map(tc => ({
                    input: tc.input,
                    ...(tc.expectedOutput !== undefined ? { expected_output: tc.expectedOutput } : {}),
                    ...(tc.expectedException ? { expected_exception: tc.expectedException } : {})
                  }))
                }
              : t.validationMode === 'numeric' && t.numericSpec
                ? {
                    type: 'numeric',
                    expected: t.numericSpec.expected,
                    absolute_tolerance: t.numericSpec.absoluteTolerance ?? 0.01,
                    relative_tolerance: t.numericSpec.relativeTolerance ?? 0
                  }
                : t.validationMode === 'json_exact' && t.jsonExactSpec
                  ? {
                      type: 'json_exact',
                      expected: t.jsonExactSpec.expected,
                      ignore_object_key_order: t.jsonExactSpec.ignoreObjectKeyOrder !== false,
                      numeric_absolute_tolerance: t.jsonExactSpec.numericAbsoluteTolerance ?? 1e-6
                    }
                  : t.validationMode === 'exact_normalized' && t.exactNormalizedSpec
                    ? {
                        type: 'exact_normalized',
                        expected: t.exactNormalizedSpec.expected,
                        normalization: t.exactNormalizedSpec.normalization
                      }
                    : t.validationMode === 'bayesian_distribution' && t.bayesianSpec
                      ? {
                          type: 'bayesian_distribution',
                          variable: t.bayesianSpec.variable,
                          states: t.bayesianSpec.states,
                          expected_probabilities: t.bayesianSpec.expectedProbabilities,
                          tolerance: t.bayesianSpec.tolerance ?? 0.0001
                        }
                      : t.validationMode === 'json_keys'
                        ? { type: 'json_keys', required_keys: t.requiredJsonKeys || [] }
                        : t.validationMode === 'regex'
                          ? { type: 'regex', pattern: t.regexPattern || '', flags: t.regexFlags ? [t.regexFlags] : [] }
                          : t.validationMode === 'exact'
                            ? { type: 'exact', expected: t.expectedExact || '' }
                            : t.validationMode === 'substring'
                              ? { type: 'substring', value: t.expectedSubstring || '' }
                              : { type: 'non_empty', min_length: t.minLength || 20 }
        },
        ...(t.expectedOutput !== undefined ? { expected_output: t.expectedOutput } : {})
      }))
    };
    const blob = new Blob([JSON.stringify(exportSpec, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeSuite.id}-schema.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRunSuite = async () => {
    if (isRunning || activeSuite.tasks.length === 0 || effectiveModels.length === 0) return;
    abortSuiteRef.current = false;
    setIsRunning(true);
    setEvaluatedItems([]);
    setOperationalFailures(0);
    setSavedNotice(null);

    const totalRuns = effectiveModels.length * activeSuite.tasks.length;
    let completedRuns = 0;
    let passedRuns = 0;
    let failedRuns = 0;

    setTerminalLogs([]);
    setSuiteProgress({
      done: 0,
      total: totalRuns,
      label:
        lang === 'it'
          ? `Inizializzazione suite "${activeSuite.name}" (${totalRuns} run)...`
          : `Initializing suite "${activeSuite.name}" (${totalRuns} runs)...`,
      passed: 0,
      failed: 0
    });
    addLog(
      'info',
      `START Suite "${activeSuite.name}" · ${effectiveModels.length} ${effectiveModels.length === 1 ? 'modello' : 'modelli'} × ${activeSuite.tasks.length} task (${totalRuns} run)`,
      `Hardware: ${selectedHardware.name} · Target: ${effectiveModels.map(m => m.name).join(', ')}`
    );

    const allItems: EvaluatedBatchItem[] = [];
    let opFailuresCount = 0;

    for (const effModel of effectiveModels) {
      if (abortSuiteRef.current) break;
      const effectiveQuant = resolveQuantForModel(effModel);

      for (let i = 0; i < activeSuite.tasks.length; i++) {
        if (abortSuiteRef.current) break;
        setCurrentTaskIndex(i);
        const task = activeSuite.tasks[i];
        const runStep = completedRuns + 1;
        const stepLabel = `[${runStep}/${totalRuns}] ${effModel.name} · ${task.id} (${task.name})`;

        setSuiteProgress({
          done: completedRuns,
          total: totalRuns,
          label: stepLabel,
          passed: passedRuns,
          failed: failedRuns
        });
        addLog(
          'info',
          `[${String(runStep).padStart(2, '0')}/${totalRuns}] RUN ${effModel.name} · ${task.id}`,
          `${task.name} · Quant: ${effectiveQuant.id} · Mode: ${task.validationMode}`
        );

        try {
          const modeTag = isBayesianSuite ? ` [${bayesianMode}]` : '';
          const res = await OllamaService.runInference({
            prompt: task.prompt,
            model: effModel,
            hardware: selectedHardware,
            quant: effectiveQuant,
            gridRegion: selectedRegion,
            baselineProtocol: 'baseline_v2',
            envMode: 'quiet_lab',
            goal: `Suite ${activeSuite.name} (${effModel.name})${modeTag}: ${task.id}`,
            host: serverConfig.host,
            bridgeHost: serverConfig.sensorBridgeHost,
            forceSimulation: effModel.isCloud ? Boolean(effModel.isEcoLogitsSimulation) : !serverConfig.isConnected,
            allowCloudSimulatorFallback: false,
            callbacks: {
              onToken: () => {},
              onPowerTick: () => {},
              onPhaseChange: (newPhase) => {
                addLog('phase', `[${effModel.name} · ${task.id}] Fase → ${newPhase}`);
              }
            }
          });

          const outcome = await evaluateTaskOutcomeAsync(res.responseSnippet, task, {
            sandboxRunner: (p) => OllamaService.evaluateCodeInSandbox(p)
          });
          const judgeEnergyJ: number | null = null;
          const {
            ecpcJ,
            ecpcGrossJ,
            ecpcIncrementalJ,
            energyPerOutputTokenCorrectResponsesJ
          } = computeEcpcMetrics({
            totalJoules: res.totalJoules,
            incrementalJoules: res.incrementalJoules,
            isCorrect: outcome.isCorrect,
            completionTokens: res.completionTokens
          });

          const enrichedResult: BenchmarkResult = {
            ...res,
            modelName: effModel.name,
            modelTag: effModel.tag,
            sourceMode: effModel.isCloud
              ? (effModel.isEcoLogitsSimulation || res.isSimulated ? 'cloud_simulator' : 'cloud_api_live')
              : (serverConfig.isConnected ? 'sensor_bridge_live' : 'simulator'),
            evaluation: {
              taskId: task.id,
              taskClass: outcome.taskClass,
              executionStatus: 'completed',
              activeEvaluationLayer: outcome.activeEvaluationLayer,
              isCorrect: outcome.isCorrect,
              correctnessVerdict: outcome.correctnessVerdict,
              partialScore: outcome.partialScore,
              complianceStatus: outcome.complianceStatus,
              complianceDetails: outcome.complianceDetails,
              originEvaluations: outcome.originEvaluations,
              lexicalOverlapScore: outcome.lexicalOverlapScore,
              lexicalOverlapMethod: outcome.lexicalOverlapMethod,
              scorerId: `schema-validator:${task.validationMode}`,
              validationReason: outcome.complianceReason,
              complianceReason: outcome.complianceReason,
              correctnessReason: outcome.correctnessReason,
              judgeEnergyJ,
              ecpcJ,
              ecpcGrossJ,
              ecpcIncrementalJ,
              energyPerOutputTokenCorrectResponsesJ,
              posteriorMae: outcome.posteriorMae,
              posteriorRmse: outcome.posteriorRmse,
              evidenceConsistency: outcome.evidenceConsistency,
              topStateMatch: outcome.topStateMatch,
              distributionValid: outcome.distributionValid,
              testsPassed: outcome.testsPassed,
              testsTotal: outcome.testsTotal
            }
          };

          allItems.push({
            task,
            result: enrichedResult,
            outcome,
            isCorrect: outcome.isCorrect === true,
            validationReason: outcome.correctnessReason || outcome.complianceReason,
            judgeEnergyJ,
            ecpcJ,
            ecpcGrossJ,
            ecpcIncrementalJ,
            energyPerOutputTokenCorrectResponsesJ
          });
          setEvaluatedItems([...allItems]);
          onSaveResult(enrichedResult);

          completedRuns += 1;
          if (outcome.isCorrect === true) {
            passedRuns += 1;
          } else if (
            outcome.correctnessVerdict === 'incorrect' ||
            outcome.correctnessVerdict === 'partially_correct'
          ) {
            failedRuns += 1;
          }

          const grossStr = typeof res.totalJoules === 'number' ? `${res.totalJoules.toFixed(2)} J` : 'N/A';
          const incStr = typeof res.incrementalJoules === 'number' ? `${res.incrementalJoules.toFixed(2)} J` : 'N/A';
          const verdictTag =
            outcome.isCorrect === true
              ? 'PASS'
              : outcome.correctnessVerdict === 'incorrect'
                ? 'FAIL'
                : (outcome.correctnessVerdict || 'UNVERIFIED').toUpperCase();
          addLog(
            outcome.isCorrect === true ? 'success' : outcome.correctnessVerdict === 'incorrect' ? 'error' : 'warn',
            `[${String(completedRuns).padStart(2, '0')}/${totalRuns}] ${verdictTag} · ${effModel.name} · ${task.id} (${res.totalDurationMs} ms)`,
            `Gross: ${grossStr} | Inc: ${incStr} | Tok: ${res.completionTokens} | ${outcome.correctnessReason || outcome.complianceReason}`
          );
          setSuiteProgress({
            done: completedRuns,
            total: totalRuns,
            label: `${effModel.name} · ${task.id} → ${verdictTag}`,
            passed: passedRuns,
            failed: failedRuns
          });
        } catch (err) {
          console.error('Task error:', err);
          opFailuresCount += 1;
          completedRuns += 1;
          failedRuns += 1;
          setOperationalFailures(opFailuresCount);
          const errMsg = err instanceof Error ? err.message : String(err);
          addLog(
            'error',
            `[${String(completedRuns).padStart(2, '0')}/${totalRuns}] ERROR · ${effModel.name} · ${task.id}`,
            errMsg
          );
          setSuiteProgress({
            done: completedRuns,
            total: totalRuns,
            label: `${effModel.name} · ${task.id} → ERROR`,
            passed: passedRuns,
            failed: failedRuns
          });
        }
      }

      // Persist scorecard for this model
      const modelItems = allItems.filter(it => it.result.modelName === effModel.name);
      if (modelItems.length > 0) {
        const batchRuns = modelItems.map(it => it.result);
        const maef = computeMaefBatchSummary(batchRuns, { operationalFailures: 0 });
        const correctItems = modelItems.filter(it => it.result.evaluation?.correctnessVerdict === 'correct');
        const overlapScores = modelItems
          .map(it => it.result.evaluation?.lexicalOverlapScore)
          .filter((s): s is number => typeof s === 'number');
        const meanLexicalOverlap = overlapScores.length > 0 ? Number((overlapScores.reduce((a, b) => a + b, 0) / overlapScores.length).toFixed(4)) : null;
        const ecpcStats = computeEcpcDistributionStats(
          correctItems
            .filter(it => isRunEnergyEligible(it.result))
            .map(it => it.ecpcGrossJ)
            .filter((v): v is number => typeof v === 'number')
        );
        const batchId = `batch_${Date.now().toString(36)}`;
        const reportPayload = {
          schemaVersion: 'casualwatt.evaluation-scorecard/2.0',
          reportKind: 'batch',
          algorithmVersion: ALGORITHM_VERSION,
          baselineProtocolVersion: BASELINE_PROTOCOL_VERSION,
          validatorVersion: VALIDATOR_VERSION,
          groundTruthSource: activeSuite.isStandardized ? `standardized:${activeSuite.id}` : `custom:${activeSuite.id}`,
          energyCalculationMethod: maef.energyMethod || (maef.energyAggregationReason ?? 'unspecified'),
          energyAggregationReason: maef.energyAggregationReason,
          fileId: batchId,
          title: `${activeSuite.name} — ${effModel.name}`,
          wallTimeUtc: new Date().toISOString(),
          suiteName: activeSuite.name,
          suiteVersion: activeSuite.version || '1.0.0',
          bayesianExperimentMode: isBayesianSuite ? bayesianMode : undefined,
          modelName: effModel.name,
          executionTarget: effModel.isCloud ? 'cloud_model' : 'local_ollama',
          hardware: selectedHardware.name,
          quantization: effectiveQuant.name,
          gridRegion: selectedRegion.name,
          complianceRate: maef.structuralComplianceRate ?? 0,
          verifiedCount: maef.nQualityConclusiveL2 + maef.nQualityConclusiveL4,
          unverifiedCount: maef.nQualityNonConclusive,
          totalEvaluated: maef.nExecutedAttempts,
          accuracyScored: maef.verifiedAccuracy,
          deterministicAccuracy: maef.deterministicAccuracy,
          humanAdjudicatedAccuracy: maef.humanAdjudicatedAccuracy,
          verifiedAccuracy: maef.verifiedAccuracy,
          allAttemptSuccessRate: maef.allAttemptSuccessRate,
          operationalFailureRate: maef.operationalFailureRate,
          scoringCoverageVerified: maef.scoringCoverageVerified,
          energyCompletenessRatio: maef.energyCompletenessRatio,
          wilsonCI95: maef.verifiedAccuracyCI ? [maef.verifiedAccuracyCI.low, maef.verifiedAccuracyCI.high] : null,
          verifiedAccuracyCIMethod: maef.verifiedAccuracyCI?.method ?? null,
          maefSummary: maef,
          meanLexicalOverlap,
          lexicalOverlapMethod: 'token_set_overlap',
          endToEndEnergyJ: maef.totalGrossEnergyJ,
          ecpcGrossJ: maef.ecpcGrossJ,
          ecpcIncrementalJ: maef.ecpcIncrementalJ,
          ecpcGrossAvailableJ: maef.ecpcGrossAvailableJ,
          ecpcIncrementalAvailableJ: maef.ecpcIncrementalAvailableJ,
          ecpcInstabilityWarning: maef.ecpcInstabilityWarning,
          ecpcMeanPerCorrectJ: ecpcStats.mean,
          ecpcMedianPerCorrectJ: ecpcStats.median,
          ecpcStdDevJ: ecpcStats.stdDev,
          energyPerOutputTokenCorrectResponsesJ: maef.energyPerOutputTokenCorrectResponsesJ,
          energyPerOutputTokenCorrectResponsesAvailableJ: maef.energyPerOutputTokenCorrectResponsesAvailableJ,
          runs: batchRuns
        };
        const persisted = await OllamaService.persistResultFile(
          reportPayload,
          serverConfig.sensorBridgeConnected ? serverConfig.sensorBridgeHost : undefined
        );
        addLog(
          'telemetry',
          `Scorecard salvata per ${effModel.name}`,
          persisted.fileId ? `File: ${persisted.fileId}.json (${modelItems.length} run)` : `${modelItems.length} run`
        );
      }
    }

    if (allItems.length > 0) {
      setSavedNotice(`Saved scorecards for ${effectiveModels.length} models.`);
    }

    const wasAborted = abortSuiteRef.current;
    addLog(
      wasAborted ? 'warn' : 'success',
      wasAborted
        ? `Suite interrotta dall'utente (${completedRuns}/${totalRuns} completate)`
        : `COMPLETE Suite "${activeSuite.name}" (${completedRuns}/${totalRuns})`,
      `PASS: ${passedRuns} | FAIL: ${failedRuns} | Errori op.: ${opFailuresCount}`
    );
    setSuiteProgress({
      done: completedRuns,
      total: totalRuns,
      label: wasAborted
        ? (lang === 'it' ? `Interrotto (${completedRuns}/${totalRuns})` : `Stopped (${completedRuns}/${totalRuns})`)
        : (lang === 'it' ? `Suite completata (${completedRuns}/${totalRuns})` : `Suite completed (${completedRuns}/${totalRuns})`),
      passed: passedRuns,
      failed: failedRuns
    });

    setIsRunning(false);
    setCurrentTaskIndex(-1);
  };

  // MAEF v1.0.1: Quality Partition and Energy Partition are completely independent
  // (rawStatus === 'INVALID' never excludes a response from accuracy calculations)
  const liveMaef = useMemo(
    () => computeMaefBatchSummary(evaluatedItems.map(it => it.result), { operationalFailures }),
    [evaluatedItems, operationalFailures]
  );

  const complianceCount = liveMaef.nCompliant;
  const totalEvaluated = liveMaef.nExecutedAttempts;
  const complianceRate = liveMaef.structuralComplianceRate ?? 0;

  const verifiedCount = liveMaef.nQualityConclusiveL2 + liveMaef.nQualityConclusiveL4;
  const correctCount = liveMaef.nCorrectL2 + liveMaef.nCorrectL4;
  const unverifiedOrIndeterminateCount = liveMaef.nQualityNonConclusive;
  const verifiedAccuracy = liveMaef.verifiedAccuracy;
  const verifiedCI = liveMaef.verifiedAccuracyCI;

  const totalEndToEndJoules: number | null = liveMaef.totalGrossEnergyJ;
  const meteredJudgeVals = evaluatedItems
    .map(it => it.judgeEnergyJ)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const totalJudgeJoules: number | null =
    meteredJudgeVals.length > 0 ? meteredJudgeVals.reduce((a, b) => a + b, 0) : null;
  const ecpcJoules: number | null = liveMaef.ecpcGrossJ;
  const ecpcIncrementalJoules: number | null = liveMaef.ecpcIncrementalJ;
  const correctItems = evaluatedItems.filter(it => it.result.evaluation?.correctnessVerdict === 'correct');
  const ecpcDistStats = useMemo(
    () =>
      computeEcpcDistributionStats(
        correctItems
          .filter(it => isRunEnergyEligible(it.result))
          .map(it => it.ecpcGrossJ)
          .filter((v): v is number => typeof v === 'number')
      ),
    [correctItems]
  );
  const energyPerOutputTokenCorrectResponsesJ: number | null =
    liveMaef.energyPerOutputTokenCorrectResponsesJ ?? liveMaef.energyPerOutputTokenCorrectResponsesAvailableJ ?? null;
  const isJPerTokUnstable =
    liveMaef.energyPerOutputTokenCorrectResponsesJ === null &&
    liveMaef.energyPerOutputTokenCorrectResponsesAvailableJ !== null &&
    liveMaef.energyPerOutputTokenCorrectResponsesAvailableJ !== undefined;

  const overlapScores = evaluatedItems
    .map(it => it.result.evaluation?.lexicalOverlapScore)
    .filter((s): s is number => typeof s === 'number');
  const meanLexicalOverlap = overlapScores.length > 0
    ? overlapScores.reduce((a, b) => a + b, 0) / overlapScores.length
    : null;

  // Category-level Breakdown (independent quality vs energy eligibility)
  const categoryBreakdown = useMemo(() => {
    const map = new Map<
      string,
      { label: string; total: number; verified: number; correct: number; unverified: number; totalJ: number | null; missingEnergy: boolean }
    >();
    for (const it of evaluatedItems) {
      const catKey = it.task.category;
      const cur = map.get(catKey) || {
        label: lang === 'it' ? it.task.categoryIt : it.task.category,
        total: 0,
        verified: 0,
        correct: 0,
        unverified: 0,
        totalJ: 0,
        missingEnergy: false
      };
      cur.total += 1;
      if (isRunEnergyEligible(it.result) && !cur.missingEnergy) {
        cur.totalJ = (cur.totalJ ?? 0) + (it.result.totalJoules as number);
      } else {
        cur.missingEnergy = true;
        cur.totalJ = null;
      }
      const verdict = it.result.evaluation?.correctnessVerdict;
      if (verdict === 'correct') {
        cur.verified += 1;
        cur.correct += 1;
      } else if (verdict === 'incorrect' || verdict === 'partially_correct') {
        cur.verified += 1;
      } else if (verdict !== 'not_applicable') {
        cur.unverified += 1;
      }
      map.set(catKey, cur);
    }
    return Array.from(map.values());
  }, [evaluatedItems, lang]);

  // Bayesian Aggregate Metrics
  const bayesianSummary = useMemo(() => {
    const bnItems = evaluatedItems.filter(it => it.task.validationMode === 'bayesian_distribution');
    if (bnItems.length === 0) return null;
    const validDistCount = bnItems.filter(it => it.outcome.distributionValid === true).length;
    const topMatches = bnItems.filter(it => it.outcome.topStateMatch === true).length;
    const maes = bnItems.map(it => it.outcome.posteriorMae).filter((v): v is number => typeof v === 'number');
    const rmses = bnItems.map(it => it.outcome.posteriorRmse).filter((v): v is number => typeof v === 'number');
    const evCons = bnItems.map(it => it.outcome.evidenceConsistency).filter((v): v is number => typeof v === 'number');
    return {
      count: bnItems.length,
      validRate: validDistCount / bnItems.length,
      topStateAcc: topMatches / bnItems.length,
      meanMae: maes.length > 0 ? maes.reduce((a, b) => a + b, 0) / maes.length : null,
      meanRmse: rmses.length > 0 ? rmses.reduce((a, b) => a + b, 0) / rmses.length : null,
      meanEvidenceConsistency: evCons.length > 0 ? evCons.reduce((a, b) => a + b, 0) / evCons.length : null
    };
  }, [evaluatedItems]);

  const grade =
    verifiedAccuracy !== null
      ? `${Math.round(verifiedAccuracy * 100)}%`
      : 'N/A';

  const handleDownloadScorecard = () => {
    const effectiveQuant = resolveQuantForModel(effectiveModel);
    const report = {
      schemaVersion: 'casualwatt.evaluation-scorecard/2.0',
      reportKind: 'batch',
      algorithmVersion: ALGORITHM_VERSION,
      baselineProtocolVersion: BASELINE_PROTOCOL_VERSION,
      validatorVersion: VALIDATOR_VERSION,
      groundTruthSource: activeSuite.isStandardized ? `standardized:${activeSuite.id}` : `custom:${activeSuite.id}`,
      energyCalculationMethod: liveMaef.energyMethod || (liveMaef.energyAggregationReason ?? 'unspecified'),
      energyAggregationReason: liveMaef.energyAggregationReason,
      suiteName: activeSuite.name,
      suiteVersion: activeSuite.version || '1.0.0',
      isStandardizedSuite: isSuiteStandardized,
      bayesianExperimentMode: isBayesianSuite ? bayesianMode : undefined,
      model: effectiveModel.name,
      hardware: selectedHardware.name,
      quantization: effectiveQuant.name,
      gridRegion: selectedRegion.name,
      complianceRate: Number(complianceRate.toFixed(4)),
      verifiedAccuracy: verifiedAccuracy !== null ? Number(verifiedAccuracy.toFixed(4)) : null,
      deterministicAccuracy: liveMaef.deterministicAccuracy,
      humanAdjudicatedAccuracy: liveMaef.humanAdjudicatedAccuracy,
      allAttemptSuccessRate: liveMaef.allAttemptSuccessRate,
      operationalFailureRate: liveMaef.operationalFailureRate,
      scoringCoverageVerified: liveMaef.scoringCoverageVerified,
      energyCompletenessRatio: liveMaef.energyCompletenessRatio,
      wilsonCI95: verifiedCI ? [verifiedCI.low, verifiedCI.high] : null,
      verifiedAccuracyCIMethod: verifiedCI?.method ?? null,
      maefSummary: liveMaef,
      verifiedCount,
      unverifiedOrIndeterminateCount,
      totalEvaluated,
      meanLexicalOverlap: meanLexicalOverlap !== null ? Number(meanLexicalOverlap.toFixed(4)) : null,
      lexicalOverlapMethod: 'token_set_overlap',
      coverage: liveMaef.scoringCoverageVerifiedAll ?? null,
      endToEndEnergyJ: totalEndToEndJoules !== null ? Number(totalEndToEndJoules.toFixed(3)) : null,
      ecpcGrossJ: ecpcJoules !== null ? Number(ecpcJoules.toFixed(3)) : null,
      ecpcIncrementalJ: ecpcIncrementalJoules !== null ? Number(ecpcIncrementalJoules.toFixed(3)) : null,
      ecpcGrossAvailableJ: liveMaef.ecpcGrossAvailableJ,
      ecpcIncrementalAvailableJ: liveMaef.ecpcIncrementalAvailableJ,
      ecpcIncrementalAvailabilityStatus: liveMaef.ecpcIncrementalAvailabilityStatus,
      ecpcInstabilityWarning: liveMaef.ecpcInstabilityWarning,
      meanEnergyCorrectOnlyGrossJ: liveMaef.meanEnergyCorrectOnlyGrossJ,
      meanEnergyCorrectOnlyIncrementalJ: liveMaef.meanEnergyCorrectOnlyIncrementalJ,
      ecpcDistributionStats: ecpcDistStats,
      energyPerOutputTokenCorrectResponsesJ: energyPerOutputTokenCorrectResponsesJ !== null ? Number(energyPerOutputTokenCorrectResponsesJ.toFixed(4)) : null,
      isolatedJudgeEnergyJ: enableIsolatedJudge && totalJudgeJoules !== null ? Number(totalJudgeJoules.toFixed(3)) : null,
      categoryBreakdown,
      bayesianSummary,
      ecoGrade: grade,
      runs: evaluatedItems.map(it => it.result)
    };

    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `casualwatt-ecpc-scorecard-${effectiveModel.tag.replace(/[:.]/g, '-')}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Header & Test Schema Library Controls */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-black text-white flex items-center gap-2">
              <Layers className="w-5 h-5 text-emerald-400" />
              {lang === 'it' ? 'Libreria Schemi di Test & Suite ECPC' : 'Test Schema Library & ECPC Suite Runner'}
            </h2>
            <p className="text-xs text-slate-400 mt-1 max-w-3xl">
              {lang === 'it'
                ? 'Scegli una suite standardizzata (SLM vs LLM) o importa/crea schemi personalizzati con validazione deterministica: unit test Python in sandbox, numeric tolerance, json_exact, exact_normalized, regex e Reti Bayesiane (Insurance BN).'
                : 'Select standardized reproducible suites (SLM vs LLM) or import/build custom schemas with deterministic validation: isolated Python code execution, numeric tolerances, json_exact, exact_normalized, regex, and Bayesian Networks.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={handleRunSuite}
              disabled={isRunning || activeSuite.tasks.length === 0 || effectiveModels.length === 0}
              title={
                effectiveModels.length === 0
                  ? (lang === 'it' ? 'Seleziona almeno un modello locale o cloud' : 'Select at least one local or cloud model')
                  : lang === 'it'
                    ? 'Esegue tutti i task della suite selezionata sui modelli scelti con validazione deterministica'
                    : 'Run all tasks of the selected schema suite across chosen models with deterministic validation'
              }
              className={`flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-bold shadow-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
                isRunning
                  ? 'bg-amber-500 text-slate-950 animate-pulse'
                  : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-emerald-500/20'
              }`}
            >
              {isRunning ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  {`Task ${currentTaskIndex + 1}/${activeSuite.tasks.length}...`}
                </>
              ) : (
                <>
                  <Play className="w-4 h-4 fill-slate-950" />
                  {lang === 'it'
                    ? `Avvia Suite Schema (${effectiveModels.length} ${effectiveModels.length === 1 ? 'modello' : 'modelli'})`
                    : `Run Schema Suite (${effectiveModels.length} ${effectiveModels.length === 1 ? 'model' : 'models'})`}
                </>
              )}
            </button>

            {isRunning && (
              <button
                type="button"
                onClick={() => {
                  abortSuiteRef.current = true;
                  addLog('warn', lang === 'it' ? 'Arresto richiesto: termine dopo il task corrente...' : 'Stop requested: halting after current task...');
                }}
                className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-rose-500 hover:bg-rose-400 text-white text-xs font-bold shadow-lg transition-all"
              >
                <Square className="w-3.5 h-3.5 fill-white" />
                {lang === 'it' ? 'Ferma' : 'Stop'}
              </button>
            )}
          </div>
        </div>

        {/* Live Progress Bar & Execution Terminal */}
        <ExecutionTerminal
          title="casualwatt-suite ~ esecuzione suite schema live"
          logs={terminalLogs}
          isRunning={isRunning}
          progress={suiteProgress}
          onClear={() => {
            setTerminalLogs([]);
            if (!isRunning) setSuiteProgress(null);
          }}
          maxHeight="max-h-56"
        />

        {/* Library Filters */}
        <div className="pt-3 border-t border-slate-800/80 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase text-slate-400 mr-1">
                <Filter className="w-3 h-3 text-emerald-400" />
                {lang === 'it' ? 'Capacità:' : 'Capability:'}
              </span>
              {DOMAIN_FILTERS.map(df => (
                <button
                  key={df.id}
                  type="button"
                  disabled={isRunning}
                  onClick={() => setDomainFilter(df.id)}
                  title={lang === 'it' ? `Filtra le suite per dominio applicativo: ${df.labelIt}` : `Filter suites by application domain: ${df.labelEn}`}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${
                    domainFilter === df.id
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                      : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200'
                  }`}
                >
                  {lang === 'it' ? df.labelIt : df.labelEn}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5 text-[11px]">
              <span className="text-[10px] font-bold uppercase text-slate-400">Eval:</span>
              {(['all', 'ground_truth', 'hybrid', 'reference_free'] as const).map(mode => (
                <button
                  key={mode}
                  type="button"
                  disabled={isRunning}
                  onClick={() => setEvalModeFilter(mode)}
                  title={
                    mode === 'ground_truth'
                      ? lang === 'it' ? 'Suite con riferimento deterministico per calcolare ECPC esatto' : 'Suites with deterministic reference to compute exact ECPC'
                      : mode === 'hybrid'
                        ? lang === 'it' ? 'Suite con mix di regole sintattiche e oracolo fattuale' : 'Suites mixing syntax checks and factual oracle'
                        : mode === 'reference_free'
                          ? lang === 'it' ? 'Suite senza ground truth unico (es. sintesi aperta)' : 'Suites without single ground truth'
                          : lang === 'it' ? 'Mostra tutte le modalità di valutazione' : 'Show all evaluation modes'
                  }
                  className={`px-2 py-1 rounded-lg font-mono text-[10px] border ${
                    evalModeFilter === mode
                      ? 'bg-teal-500/20 text-teal-300 border-teal-500/50'
                      : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200'
                  }`}
                >
                  {mode}
                </button>
              ))}
            </div>
          </div>

          {/* Quick Suite Gallery Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {filteredSuites.map(s => {
              const selected = s.id === activeSuite.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  disabled={isRunning}
                  onClick={() => {
                    setActiveSuiteId(s.id);
                    setEvaluatedItems([]);
                  }}
                  title={s.description}
                  className={`text-left p-3 rounded-xl border transition-all ${
                    selected
                      ? 'bg-emerald-950/35 border-emerald-500/60 ring-1 ring-emerald-500/30'
                      : 'bg-slate-950/70 border-slate-800 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-[10px] font-mono font-bold text-emerald-400 flex items-center gap-1">
                      {s.isStandardized ? <Lock className="w-3 h-3" /> : <FileCode2 className="w-3 h-3 text-amber-400" />}
                      {s.isStandardized ? `STD v${s.version || '1.0.0'}` : 'CUSTOM'}
                    </span>
                    <span className="text-[10px] font-mono text-slate-400">{s.tasks.length} tasks</span>
                  </div>
                  <div className="text-xs font-bold text-white line-clamp-1">{s.name}</div>
                  <div className="text-[10px] text-slate-400 mt-0.5 line-clamp-2">{s.description}</div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Active Suite Metadata & Controls Bar */}
        <div className="pt-4 border-t border-slate-800 grid grid-cols-1 md:grid-cols-12 gap-3 text-xs">
          <div className="md:col-span-4">
            <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
              {lang === 'it' ? 'Schema di Test Attivo' : 'Active Test Schema Suite'}
            </label>
            <select
              value={activeSuite.id}
              disabled={isRunning}
              onChange={(e) => {
                setActiveSuiteId(e.target.value);
                setEvaluatedItems([]);
              }}
              title={lang === 'it' ? 'Seleziona rapidamente qualsiasi suite standardizzata (STD) o personalizzata (CUSTOM)' : 'Quickly switch between any standardized (STD) or custom suite'}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white font-semibold"
            >
              {testSuites.map(s => (
                <option key={s.id} value={s.id}>
                  {s.isStandardized ? '[STD] ' : '[CUSTOM] '}
                  {s.name} ({s.tasks.length} tasks)
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-4 space-y-2">
            <div className="flex items-center justify-between">
              <label className="block text-[10px] font-bold uppercase text-slate-400">
                {lang === 'it' ? '1. Modelli Locali Ollama (Installati)' : '1. Local Ollama Models (Installed)'}
              </label>
              <span className="text-[10px] font-mono text-emerald-400">
                {selectedLocalIds.length} sel.
              </span>
            </div>
            <div className="bg-slate-950 border border-slate-700 rounded-xl p-2.5 max-h-52 overflow-y-auto space-y-1 text-xs">
              {installedModels.length > 0 ? (
                installedModels.map(lm => (
                  <label key={lm.id} className="flex items-center gap-2 cursor-pointer p-1 hover:bg-slate-900 rounded">
                    <input
                      type="checkbox"
                      disabled={isRunning}
                      checked={selectedLocalIds.includes(lm.id)}
                      onChange={(e) => {
                        if (e.target.checked) setSelectedLocalIds(prev => [...prev, lm.id]);
                        else setSelectedLocalIds(prev => prev.filter(id => id !== lm.id));
                      }}
                      className="rounded border-slate-700 text-teal-500 focus:ring-0"
                    />
                    <span className="text-slate-200">[LIVE] {lm.name} ({lm.parameterLabel})</span>
                  </label>
                ))
              ) : (
                <p className="text-[10px] text-slate-500 p-1">
                  {lang === 'it'
                    ? 'Nessun modello Ollama locale installato rilevato.'
                    : 'No local Ollama models detected.'}
                </p>
              )}
            </div>
          </div>

          <div className="md:col-span-4 space-y-2">
            <div className="flex items-center justify-between">
              <label className="block text-[10px] font-bold uppercase text-slate-400">
                {lang === 'it' ? '2. Modelli Cloud (Live .env + Simulazione EcoLogits)' : '2. Cloud Models (Live .env + EcoLogits Sim)'}
              </label>
              <span className="text-[10px] font-mono text-purple-300">
                {selectedCloudIds.length} sel.
              </span>
            </div>
            <div className="bg-slate-950 border border-slate-700 rounded-xl p-2.5 max-h-52 overflow-y-auto space-y-2 text-xs">
              <div>
                <div className="text-[9px] font-bold uppercase tracking-wider text-emerald-400 px-1 pb-1 border-b border-slate-800/80 mb-1">
                  {lang === 'it' ? 'API Live (Provider attivi in .env)' : 'Live APIs (Active .env Providers)'}
                </div>
                {configuredLiveCloudModels.length > 0 ? (
                  configuredLiveCloudModels.map(cm => (
                    <label key={cm.id} className="flex items-center gap-2 cursor-pointer p-1 hover:bg-slate-900 rounded">
                      <input
                        type="checkbox"
                        disabled={isRunning}
                        checked={selectedCloudIds.includes(cm.id)}
                        onChange={(e) => {
                          if (e.target.checked) setSelectedCloudIds(prev => [...prev, cm.id]);
                          else setSelectedCloudIds(prev => prev.filter(id => id !== cm.id));
                        }}
                        className="rounded border-slate-700 text-emerald-500 focus:ring-0"
                      />
                      <span className="text-slate-200">
                        <span className="text-emerald-400 font-mono text-[10px] mr-1">[LIVE]</span>
                        {cm.name} <span className="text-slate-400 text-[10px]">({cm.cloudProviderId})</span>
                      </span>
                    </label>
                  ))
                ) : (
                  <p className="text-[10px] text-slate-500 px-1 py-1">
                    {lang === 'it'
                      ? 'Nessun provider cloud attivo nel file .env del server. Aggiungi una chiave in .env e clicca Aggiorna qui sotto.'
                      : 'No active cloud provider in server .env. Add a key in .env and click Refresh below.'}
                  </p>
                )}
              </div>

              <div>
                <div className="text-[9px] font-bold uppercase tracking-wider text-cyan-400 px-1 pb-1 border-b border-slate-800/80 mb-1">
                  {lang === 'it' ? 'Simulazione EcoLogits (models.json — Senza API Key)' : 'EcoLogits Simulation (models.json — Key-Free)'}
                </div>
                {ECOLOGITS_SIMULATION_MODELS.filter(m => m.cloudCapability !== 'video_impacts').map(cm => (
                  <label key={cm.id} className="flex items-center gap-2 cursor-pointer p-1 hover:bg-slate-900 rounded">
                    <input
                      type="checkbox"
                      disabled={isRunning}
                      checked={selectedCloudIds.includes(cm.id)}
                      onChange={(e) => {
                        if (e.target.checked) setSelectedCloudIds(prev => [...prev, cm.id]);
                        else setSelectedCloudIds(prev => prev.filter(id => id !== cm.id));
                      }}
                      className="rounded border-slate-700 text-cyan-500 focus:ring-0"
                    />
                    <span className="text-slate-200">
                      <span className="text-cyan-400 font-mono text-[10px] mr-1">[SIM]</span>
                      {cm.name.replace(' [Simulazione EcoLogits]', '').replace(' [Simulazione EcoLogits / Roofline]', '')}
                    </span>
                  </label>
                ))}
              </div>
            </div>

            <CloudEnvStatusPanel
              lang={lang}
              cloudProviders={cloudProviders}
              isChecking={isCheckingCloudProviders}
              onRefresh={onRefreshCloudProviders}
              compact
            />
          </div>

          <div className="md:col-span-4 flex flex-wrap items-end gap-2">
            {isSuiteStandardized ? (
              <button
                type="button"
                disabled={isRunning}
                onClick={() => handleDuplicateAsCustom(activeSuite)}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold border border-slate-700"
                title={lang === 'it' ? 'Duplica suite standard per modificarla' : 'Clone standardized suite to edit'}
              >
                <Copy className="w-3.5 h-3.5 text-emerald-400" />
                {lang === 'it' ? 'Duplica & Modifica' : 'Clone to Edit'}
              </button>
            ) : (
              <button
                type="button"
                disabled={isRunning}
                onClick={() => setShowSchemaEditor(v => !v)}
                title={lang === 'it' ? 'Mostra o nasconde l’editor dei task per questa suite custom' : 'Show or hide the task editor for this custom suite'}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold border border-slate-700"
              >
                <FileCode2 className="w-3.5 h-3.5 text-emerald-400" />
                {showSchemaEditor ? 'Hide Editor' : 'Edit / Add Tasks'}
              </button>
            )}
            <button
              type="button"
              disabled={isRunning}
              onClick={handleCreateEmptySuite}
              title={lang === 'it' ? 'Crea una nuova suite vuota personalizzabile da zero' : 'Create a blank custom suite from scratch'}
              className="flex items-center gap-1 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold border border-slate-700"
            >
              <Plus className="w-3.5 h-3.5 text-teal-400" /> New Suite
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title={lang === 'it' ? 'Carica uno schema di benchmark esterno da file .json o .jsonl' : 'Import external benchmark schema from .json or .jsonl file'}
              className="flex items-center gap-1 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold border border-slate-700"
            >
              <Upload className="w-3.5 h-3.5 text-amber-400" /> Import JSON/JSONL
            </button>
            <button
              type="button"
              onClick={handleExportSchemaSpec}
              className="flex items-center gap-1 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold border border-slate-700"
              title="Export schema in casualwatt.custom_benchmark format"
            >
              <Download className="w-3.5 h-3.5 text-purple-400" /> Export Spec
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.jsonl"
              onChange={handleImportSchemaFile}
              className="hidden"
            />
          </div>
        </div>

        {/* Protocol Row: Judge Isolation + Bayesian Experimental Mode + Execution Metadata */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <label
              className="flex items-center gap-2 text-slate-300 cursor-pointer bg-slate-950 px-3 py-1.5 rounded-lg border border-slate-800"
              title={
                lang === 'it'
                  ? 'Registra in un campo separato (judge_energy_j) l’energia impiegata dal verificatore, senza mai mescolarla all’ECPC del modello'
                  : 'Track verifier/judge energy separately in judge_energy_j without ever mixing it into model ECPC'
              }
            >
              <input
                type="checkbox"
                checked={enableIsolatedJudge}
                disabled={isRunning}
                onChange={(e) => setEnableIsolatedJudge(e.target.checked)}
                className="accent-purple-500 rounded"
              />
              <Scale className="w-3.5 h-3.5 text-purple-400" />
              <span>{lang === 'it' ? 'Isola judge_energy_j separato' : 'Track isolated judge_energy_j'}</span>
            </label>

            {isSuiteStandardized && (
              <span
                title={lang === 'it' ? 'Le suite standard hanno prompt e riferimenti bloccati per garantire confronti riproducibili; usa Duplica per crearne una variante' : 'Standard suites lock prompts and references for reproducibility; clone to edit'}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px] text-slate-300 font-mono"
              >
                <Lock className="w-3 h-3 text-emerald-400" />
                {lang === 'it'
                  ? `Suite Standard Immutabile (v${activeSuite.version || '1.0.0'})`
                  : `Immutable Standardized Suite (v${activeSuite.version || '1.0.0'})`}
              </span>
            )}

            {isBayesianSuite && (
              <div
                className="inline-flex items-center gap-1.5 bg-slate-950 border border-teal-500/40 px-2.5 py-1 rounded-lg"
                title={
                  lang === 'it'
                    ? 'bayesian_reasoning: il modello calcola a mente; bayesian_tool_use: il modello invia JSON al solver bayesiano esatto'
                    : 'bayesian_reasoning: pure LLM reasoning; bayesian_tool_use: LLM emits parameters for the exact BN solver'
                }
              >
                <Network className="w-3.5 h-3.5 text-teal-400" />
                <span className="text-[10px] font-bold uppercase text-teal-300">BN Mode:</span>
                <select
                  value={bayesianMode}
                  disabled={isRunning}
                  onChange={(e) => setBayesianMode(e.target.value as BayesianExperimentMode)}
                  className="bg-transparent text-[11px] font-mono text-white focus:outline-none"
                >
                  <option value="bayesian_reasoning" className="bg-slate-900">
                    bayesian_reasoning (no tools)
                  </option>
                  <option value="bayesian_tool_use" className="bg-slate-900">
                    bayesian_tool_use (solver-assisted)
                  </option>
                </select>
              </div>
            )}
          </div>

          {savedNotice && (
            <div className="flex items-center gap-2 text-emerald-400 font-mono text-[11px]">
              <Save className="w-3.5 h-3.5" />
              <span>{savedNotice}</span>
              <button
                type="button"
                onClick={onOpenResultsViewer}
                className="underline text-teal-300 hover:text-white inline-flex items-center gap-1 ml-1"
              >
                <FileBarChart2 className="w-3.5 h-3.5" /> View Report
              </button>
            </div>
          )}
        </div>

        {importNotice && (
          <div
            className={`text-xs font-mono px-3 py-2 rounded-xl border ${
              importNotice.type === 'ok'
                ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-300'
                : 'bg-rose-950/40 border-rose-500/40 text-rose-300'
            }`}
          >
            {importNotice.text}
          </div>
        )}
      </div>

      {/* Schema Task Builder (Editable Custom Suites Only) */}
      {showSchemaEditor && !isSuiteStandardized && (
        <form onSubmit={handleAddTask} className="bg-slate-900/90 border border-emerald-500/30 rounded-2xl p-5 shadow-xl space-y-4 text-xs">
          <h3 className="font-bold text-white text-sm flex items-center gap-2">
            <Plus className="w-4 h-4 text-emerald-400" />
            {lang === 'it' ? `Aggiungi Task allo Schema: ${activeSuite.name}` : `Add Validation Task to: ${activeSuite.name}`}
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <input
              type="text"
              required
              placeholder="Task Name"
              value={newTaskName}
              onChange={(e) => setNewTaskName(e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
            />
            <input
              type="text"
              placeholder="Category"
              value={newTaskCategory}
              onChange={(e) => setNewTaskCategory(e.target.value)}
              className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white"
            />
            <select
              value={newTaskDifficulty}
              onChange={(e) => setNewTaskDifficulty(e.target.value as TaskDifficulty)}
              className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white font-semibold"
            >
              <option value="easy">Difficulty: Easy</option>
              <option value="medium">Difficulty: Medium</option>
              <option value="hard">Difficulty: Hard</option>
            </select>
            <select
              value={newTaskMode}
              onChange={(e) => setNewTaskMode(e.target.value as SchemaValidationMode)}
              className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white font-semibold"
            >
              <option value="json_keys">JSON Required Keys</option>
              <option value="json_exact">JSON Exact Value/Type</option>
              <option value="numeric">Numeric Tolerance</option>
              <option value="exact_normalized">Exact Normalized</option>
              <option value="exact">Exact Strict Match</option>
              <option value="regex">Regex Pattern Match</option>
              <option value="substring">Contains Substring</option>
              <option value="non_empty">Non-Empty Min Length</option>
            </select>
          </div>

          <textarea
            required
            rows={2}
            placeholder="Prompt sent to LLM..."
            value={newTaskPrompt}
            onChange={(e) => setNewTaskPrompt(e.target.value)}
            className="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 text-white font-mono"
          />

          <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
            {newTaskMode === 'json_keys' && (
              <input
                type="text"
                placeholder="Comma-separated JSON keys (e.g. cpu, gpu, watts)"
                value={newTaskKeys}
                onChange={(e) => setNewTaskKeys(e.target.value)}
                className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-teal-300 font-mono"
              />
            )}
            {newTaskMode === 'numeric' && (
              <div className="flex-1 flex gap-2">
                <input
                  type="number"
                  step="any"
                  placeholder="Expected number"
                  value={newTaskNumExpected}
                  onChange={(e) => setNewTaskNumExpected(e.target.value)}
                  className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-teal-300 font-mono"
                />
                <input
                  type="number"
                  step="any"
                  placeholder="Abs tolerance"
                  value={newTaskNumTol}
                  onChange={(e) => setNewTaskNumTol(e.target.value)}
                  className="w-32 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-teal-300 font-mono"
                />
              </div>
            )}
            {(newTaskMode === 'exact' || newTaskMode === 'exact_normalized' || newTaskMode === 'json_exact') && (
              <input
                type="text"
                placeholder={newTaskMode === 'json_exact' ? 'Expected JSON e.g. {"status":"open","priority":2}' : 'Expected exact ground truth'}
                value={newTaskExpected}
                onChange={(e) => setNewTaskExpected(e.target.value)}
                className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-teal-300 font-mono"
              />
            )}
            {newTaskMode === 'regex' && (
              <input
                type="text"
                placeholder="Regex pattern (e.g. ^CODICE-AX19$)"
                value={newTaskRegex}
                onChange={(e) => setNewTaskRegex(e.target.value)}
                className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-teal-300 font-mono"
              />
            )}
            {newTaskMode === 'substring' && (
              <input
                type="text"
                placeholder="Expected substring..."
                value={newTaskSubstring}
                onChange={(e) => setNewTaskSubstring(e.target.value)}
                className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-teal-300 font-mono"
              />
            )}
            {newTaskMode === 'non_empty' && (
              <span className="text-slate-400">Requires non-empty output of at least 20 chars.</span>
            )}

            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold"
            >
              Add Task
            </button>
          </div>
        </form>
      )}

      {/* Task Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {activeSuite.tasks.map((task, idx) => {
          const isCurrent = currentTaskIndex === idx;
          const item = evaluatedItems[idx];
          const isDone = !!item;
          const verdict = item?.result.evaluation?.correctnessVerdict;

          return (
            <div
              key={task.id}
              className={`bg-slate-900/90 border rounded-2xl p-5 shadow-lg transition-all ${
                isCurrent
                  ? 'border-amber-500 ring-2 ring-amber-500/20'
                  : isDone
                    ? verdict === 'correct'
                      ? 'border-emerald-500/40'
                      : verdict === 'incorrect'
                        ? 'border-rose-500/40'
                        : 'border-amber-500/40'
                    : 'border-slate-800'
              }`}
            >
              <div className="flex items-start justify-between gap-3 mb-2">
                <div>
                  <div className="flex flex-wrap items-center gap-1.5 mb-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
                      #{String(idx + 1).padStart(2, '0')} • {lang === 'it' ? task.categoryIt : task.category}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-[9px] font-mono text-slate-300">
                      {task.validationMode}
                    </span>
                    {task.difficulty && (
                      <span className="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-[9px] font-mono text-amber-300 uppercase">
                        {task.difficulty}
                      </span>
                    )}
                    {task.evaluationMode && (
                      <span className="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-[9px] font-mono text-teal-300">
                        {task.evaluationMode}
                      </span>
                    )}
                  </div>
                  <h3 className="font-bold text-white text-sm">{task.name}</h3>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {!isSuiteStandardized && activeSuite.tasks.length > 1 && !isRunning && (
                    <button
                      type="button"
                      onClick={() => handleRemoveTask(task.id)}
                      className="p-1 text-slate-500 hover:text-rose-400"
                      title="Delete task"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                  {isDone && (
                    <div className="flex items-center gap-1">
                      <span className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-bold border ${
                        item.result.evaluation?.complianceStatus === 'pass'
                          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                          : 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                      }`}>
                        {item.result.evaluation?.complianceStatus === 'pass' ? 'RULES: PASS' : 'RULES: FAIL'}
                      </span>
                      <span className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-bold border ${
                        verdict === 'correct'
                          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                          : verdict === 'incorrect'
                            ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                            : 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                      }`}>
                        {verdict ? verdict.toUpperCase() : 'UNVERIFIED'}
                      </span>
                    </div>
                  )}
                  {isCurrent ? (
                    <RefreshCw className="w-5 h-5 text-amber-400 animate-spin" />
                  ) : isDone ? (
                    verdict === 'correct' ? (
                      <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                    ) : verdict === 'incorrect' ? (
                      <XCircle className="w-5 h-5 text-rose-400" />
                    ) : (
                      <ShieldAlert className="w-5 h-5 text-amber-400" />
                    )
                  ) : (
                    <Clock className="w-5 h-5 text-slate-600" />
                  )}
                </div>
              </div>

              <p className="text-xs text-slate-400 mb-3 line-clamp-2 italic font-mono bg-slate-950/60 p-2.5 rounded-lg border border-slate-800/60">
                &quot;{task.prompt}&quot;
              </p>

              {item ? (
                <div className="space-y-2">
                  <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-center text-xs bg-slate-950 p-2.5 rounded-xl border border-slate-800 font-mono tabular-nums">
                    <div>
                      <span className="text-[10px] text-slate-400 block">Gate</span>
                      {(() => {
                        const rawGate = normalizeRawQualityStatus(
                          item.result.rawStatus || item.result.qualityStatus || item.result.qualityBadge
                        );
                        const desc = getQualityDisplayDescriptor(rawGate, lang, {
                          isSimulated: item.result.isSimulated,
                          domain: item.result.grossEnergy?.domain,
                          method: item.result.grossEnergy?.method
                        });
                        return (
                          <div className="leading-tight">
                            <span className={`font-bold block ${desc.textClass}`}>{desc.qualityLabel}</span>
                            <span className="text-[9px] text-slate-400 block">{desc.provenanceLabel}</span>
                          </div>
                        );
                      })()}
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block">Energy</span>
                      <span className="font-bold text-rose-400">
                        {item.result.totalJoules !== null ? `${item.result.totalJoules} J` : 'UNAVAILABLE'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block">E_inc</span>
                      <span className={`font-bold ${(item.result.incrementalJoules ?? 0) < 0 ? 'text-amber-400' : 'text-emerald-400'}`}>
                        {item.result.incrementalJoules !== null ? `${item.result.incrementalJoules} J` : 'N/A'}
                      </span>
                      {item.result.incrementalJoules !== null &&
                        (item.result.qualityBadge !== 'VALID' || item.result.baselineEvidence?.isStable === false) && (
                          <span
                            className="text-[9px] text-amber-400 font-bold block"
                            title={lang === 'it' ? 'Valore mantenuto a fini diagnostici: baseline instabile o qualità non VALID' : 'Value retained for diagnostics: unstable baseline or non-VALID gate'}
                          >
                            ⚠ {lang === 'it' ? 'instabile' : 'unstable'}
                          </span>
                        )}
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block">ECPC (Gross / Inc)</span>
                      {(() => {
                        const isItemUnstable =
                          item.result.qualityBadge !== 'VALID' || item.result.baselineEvidence?.isStable === false;
                        const shownGross =
                          item.ecpcGrossJ !== null
                            ? item.ecpcGrossJ
                            : item.outcome.correctnessVerdict === 'correct' && typeof item.result.totalJoules === 'number'
                              ? item.result.totalJoules
                              : null;
                        const shownInc =
                          item.ecpcIncrementalJ !== null
                            ? item.ecpcIncrementalJ
                            : item.outcome.correctnessVerdict === 'correct' && typeof item.result.incrementalJoules === 'number'
                              ? item.result.incrementalJoules
                              : null;
                        return (
                          <>
                            <span className={`font-bold ${isItemUnstable && shownGross !== null ? 'text-amber-300' : 'text-emerald-300'}`}>
                              {shownGross !== null ? `${shownGross.toFixed(1)} J` : 'UNDEF'}
                            </span>
                            {shownInc !== null && (
                              <span className={`text-[10px] block ${isItemUnstable ? 'text-amber-400' : 'text-slate-400'}`}>
                                inc {shownInc.toFixed(1)} J{isItemUnstable ? ' ⚠' : ''}
                              </span>
                            )}
                          </>
                        );
                      })()}
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block">J/tok (Correct)</span>
                      <span className="font-bold text-teal-300">
                        {item.energyPerOutputTokenCorrectResponsesJ !== null ? `${item.energyPerOutputTokenCorrectResponsesJ.toFixed(3)} J/t` : 'UNDEF'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block">Judge</span>
                      <span className="font-bold text-purple-300">{item.judgeEnergyJ !== null ? `${item.judgeEnergyJ} J` : 'N/A'}</span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
                    <span>{item.validationReason}</span>
                    {typeof item.outcome.testsTotal === 'number' && (
                      <span className="text-emerald-300">
                        Unit tests: {item.outcome.testsPassed ?? 0}/{item.outcome.testsTotal}
                      </span>
                    )}
                    {typeof item.outcome.posteriorMae === 'number' && (
                      <span className="text-teal-300">
                        MAE: {item.outcome.posteriorMae.toFixed(4)} • RMSE: {item.outcome.posteriorRmse?.toFixed(4)}
                      </span>
                    )}
                  </div>
                </div>
              ) : (
                <div className="text-[11px] text-slate-500 font-mono flex items-center justify-between">
                  <span>{isCurrent ? 'Acquiring inference + telemetry...' : 'Pending execution'}</span>
                  {task.tags && task.tags.length > 0 && (
                    <span className="text-[10px] text-slate-500">{task.tags.slice(0, 3).join(' • ')}</span>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Aggregate ECPC & Scorecard */}
      {evaluatedItems.length > 0 && evaluatedItems.length === activeSuite.tasks.length && (
        <div className="bg-gradient-to-tr from-slate-900 via-slate-900 to-emerald-950/40 border border-emerald-500/40 rounded-2xl p-6 shadow-2xl space-y-5">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-slate-800 pb-4">
            <div className="flex items-center gap-3">
              <div className="w-14 h-14 rounded-2xl bg-emerald-500/20 border border-emerald-500/50 flex items-center justify-center text-2xl font-black text-emerald-400">
                {grade}
              </div>
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 block">
                  ECPC (GROSS / INC) &amp; SCHEMA SCORECARD {isBayesianSuite ? `• ${bayesianMode.toUpperCase()}` : ''}
                </span>
                <h3 className="text-lg font-bold text-white">
                  {effectiveModel.name} — {activeSuite.name}
                </h3>
              </div>
            </div>

            <button
              onClick={handleDownloadScorecard}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold border border-slate-700 transition-all"
            >
              <Download className="w-4 h-4 text-emerald-400" />
              Download Evaluation JSON
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs tabular-nums">
            <div className="bg-slate-950/80 p-3.5 rounded-xl border border-slate-800">
              <span className="text-slate-400 block text-[10px] uppercase font-bold">
                {lang === 'it' ? 'Conformità Regole' : 'Structural Compliance'}
              </span>
              <span className="text-xl font-bold font-mono text-emerald-400 mt-1 block">
                {(complianceRate * 100).toFixed(0)}%
              </span>
              <span className="text-[10px] text-slate-400 font-mono">
                {complianceCount}/{totalEvaluated} {lang === 'it' ? 'pass sintattici' : 'passed syntax'}
              </span>
            </div>

            <div className="bg-slate-950/80 p-3.5 rounded-xl border border-slate-800">
              <span className="text-slate-400 block text-[10px] uppercase font-bold">
                {lang === 'it' ? 'Verified Accuracy (L2+L4)' : 'Verified Accuracy (L2+L4)'}
              </span>
              <span className="text-xl font-bold font-mono text-white mt-1 block">
                {verifiedAccuracy !== null ? `${(verifiedAccuracy * 100).toFixed(1)}%` : 'UNVERIFIED'}
              </span>
              <span className="text-[10px] text-slate-400 font-mono block">
                {verifiedCI
                  ? `${verifiedCI.method === 'clopper_pearson' ? 'CP' : 'Wilson'} [${(verifiedCI.low * 100).toFixed(0)}%, ${(verifiedCI.high * 100).toFixed(0)}%] (${correctCount}/${verifiedCount})`
                  : lang === 'it' ? 'Nessun task verificato' : 'No verified ground truth'}
              </span>
              <span className="text-[10px] text-slate-500 font-mono block">
                All-Attempt: {liveMaef.allAttemptSuccessRate !== null ? `${(liveMaef.allAttemptSuccessRate * 100).toFixed(1)}%` : 'N/A'} • Cov: {liveMaef.scoringCoverageVerified !== null ? `${(liveMaef.scoringCoverageVerified * 100).toFixed(0)}%` : 'N/A'}
              </span>
            </div>

            {(() => {
              const displayGross = ecpcJoules ?? liveMaef.ecpcGrossAvailableJ;
              const displayInc = ecpcIncrementalJoules ?? liveMaef.ecpcIncrementalAvailableJ;
              const hasInstability =
                Boolean(liveMaef.ecpcInstabilityWarning) ||
                (displayGross !== null && ecpcJoules === null) ||
                (displayInc !== null && ecpcIncrementalJoules === null);
              return (
                <div
                  className={`bg-slate-950/80 p-3.5 rounded-xl border ${
                    hasInstability ? 'border-amber-500/50' : 'border-emerald-500/30'
                  }`}
                  title={liveMaef.ecpcInstabilityWarning ?? undefined}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-emerald-400 block text-[10px] uppercase font-bold">ECPC Gross / Inc</span>
                    {hasInstability && (displayGross !== null || displayInc !== null) && (
                      <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 font-mono font-bold">
                        ⚠ {lang === 'it' ? 'INSTABILE' : 'UNSTABLE'}
                      </span>
                    )}
                  </div>
                  <span className={`text-xl font-bold font-mono mt-1 block ${hasInstability ? 'text-amber-300' : 'text-emerald-300'}`}>
                    {displayGross !== null ? `${displayGross.toFixed(1)} J` : 'UNDEFINED'}
                  </span>
                  <span className="text-[10px] text-slate-400 font-mono block">
                    {correctCount > 0
                      ? `${correctCount} ok • Inc: ${displayInc !== null ? `${displayInc.toFixed(1)} J` : 'N/A'}`
                      : lang === 'it' ? 'Indefinito (0 corrette)' : 'Undefined (0 correct)'}
                  </span>
                  {liveMaef.meanEnergyCorrectOnlyGrossJ !== null && (
                    <span className="text-[10px] text-slate-400 font-mono block">
                      Ē_corr: {liveMaef.meanEnergyCorrectOnlyGrossJ.toFixed(1)} J
                      {liveMaef.meanEnergyCorrectOnlyIncrementalJ !== null
                        ? ` (inc ${liveMaef.meanEnergyCorrectOnlyIncrementalJ.toFixed(1)} J)`
                        : ''}
                    </span>
                  )}
                  {hasInstability && liveMaef.ecpcInstabilityWarning && (
                    <span className="text-[9px] text-amber-300/90 font-mono block mt-0.5 leading-tight">
                      ⚠ {liveMaef.ecpcInstabilityWarning}
                    </span>
                  )}
                  <span className="text-[10px] text-slate-500 font-mono block">
                    E-Valid: {liveMaef.nEnergyEligible}/{liveMaef.nTotalAttempts}
                    {ecpcDistStats.count > 0 ? ` • Med ${ecpcDistStats.median?.toFixed(1)}J` : ''}
                  </span>
                </div>
              );
            })()}

            <div className={`bg-slate-950/80 p-3.5 rounded-xl border ${isJPerTokUnstable && energyPerOutputTokenCorrectResponsesJ !== null ? 'border-amber-500/40' : 'border-teal-500/30'}`}>
              <div className="flex items-center justify-between gap-1">
                <span className="text-teal-400 block text-[10px] uppercase font-bold">J/tok (Correct Resp.)</span>
                {isJPerTokUnstable && energyPerOutputTokenCorrectResponsesJ !== null ? (
                  <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 font-mono font-bold">
                    ⚠ {lang === 'it' ? 'INSTABILE' : 'UNSTABLE'}
                  </span>
                ) : (
                  <span className="text-[9px] px-1 rounded bg-teal-500/10 text-teal-400 font-mono">
                    {lang === 'it' ? 'Euristica' : 'Heuristic'}
                  </span>
                )}
              </div>
              <span className={`text-xl font-bold font-mono mt-1 block ${isJPerTokUnstable && energyPerOutputTokenCorrectResponsesJ !== null ? 'text-amber-300' : 'text-teal-300'}`}>
                {energyPerOutputTokenCorrectResponsesJ !== null ? `${energyPerOutputTokenCorrectResponsesJ.toFixed(3)} J/t` : 'UNDEFINED'}
              </span>
              <span className="text-[10px] text-slate-400 font-mono">
                {lang === 'it' ? 'Token emessi su corrette' : 'Output tokens on correct'}
              </span>
            </div>

            <div className="bg-slate-950/80 p-3.5 rounded-xl border border-purple-500/30">
              <span className="text-purple-300 block text-[10px] uppercase font-bold">Isolated Judge Energy</span>
              <span className="text-xl font-bold font-mono text-purple-300 mt-1 block">
                {enableIsolatedJudge
                  ? totalJudgeJoules !== null
                    ? `${totalJudgeJoules.toFixed(1)} J`
                    : 'N/A (Unmetered)'
                  : 'DISABLED'}
              </span>
              <span className="text-[10px] text-slate-400 font-mono">Separate boundary (not synthesized)</span>
            </div>

            <div className="bg-slate-950/80 p-3.5 rounded-xl border border-slate-800">
              <span className="text-slate-400 block text-[10px] uppercase font-bold">
                {lang === 'it' ? 'Non-Concl. / OpFail' : 'Non-Concl. / OpFail'}
              </span>
              <span className="text-xl font-bold font-mono text-amber-300 mt-1 block">
                {unverifiedOrIndeterminateCount} / {liveMaef.nOperationalFailures}
              </span>
              <span className="text-[10px] text-slate-400 font-mono">
                OpFail: {liveMaef.operationalFailureRate !== null ? `${(liveMaef.operationalFailureRate * 100).toFixed(1)}%` : '0.0%'}
              </span>
            </div>
          </div>

          {/* Bayesian Network Specific Metrics */}
          {bayesianSummary && (
            <div className="bg-slate-950/90 border border-teal-500/30 rounded-xl p-4 space-y-2">
              <div className="text-[11px] font-bold uppercase text-teal-300 flex items-center gap-1.5">
                <Network className="w-3.5 h-3.5" />
                {lang === 'it'
                  ? `Metriche Inferenza Bayesiana (${bayesianMode})`
                  : `Bayesian Network Inference Metrics (${bayesianMode})`}
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono">
                <div>
                  <span className="text-[10px] text-slate-400 block">Valid Distribution Rate</span>
                  <span className="text-sm font-bold text-white">{(bayesianSummary.validRate * 100).toFixed(1)}%</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block">Top-State Accuracy</span>
                  <span className="text-sm font-bold text-emerald-300">{(bayesianSummary.topStateAcc * 100).toFixed(1)}%</span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block">Mean Posterior MAE</span>
                  <span className="text-sm font-bold text-teal-300">
                    {bayesianSummary.meanMae !== null ? bayesianSummary.meanMae.toFixed(5) : 'N/A'}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block">Mean Posterior RMSE</span>
                  <span className="text-sm font-bold text-purple-300">
                    {bayesianSummary.meanRmse !== null ? bayesianSummary.meanRmse.toFixed(5) : 'N/A'}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Category Breakdown Table */}
          {categoryBreakdown.length > 1 && (
            <div className="bg-slate-950/80 border border-slate-800 rounded-xl overflow-hidden">
              <div className="px-4 py-2.5 border-b border-slate-800 text-[11px] font-bold uppercase text-slate-300 flex items-center gap-1.5">
                <CheckSquare className="w-3.5 h-3.5 text-emerald-400" />
                {lang === 'it' ? 'Accuratezza & ECPC per Categoria' : 'Per-Category Accuracy & ECPC Breakdown'}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs font-mono">
                  <thead className="bg-slate-900/80 text-[10px] uppercase text-slate-400">
                    <tr>
                      <th className="px-4 py-2">Category</th>
                      <th className="px-4 py-2">Correct / Verified</th>
                      <th className="px-4 py-2">Unverified</th>
                      <th className="px-4 py-2">Accuracy</th>
                      <th className="px-4 py-2">Energy (J)</th>
                      <th className="px-4 py-2">ECPC (J/Correct)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {categoryBreakdown.map(row => {
                      const acc = row.verified > 0 ? `${((row.correct / row.verified) * 100).toFixed(0)}%` : 'UNVERIFIED';
                      const catEcpc = row.correct > 0 && row.totalJ !== null ? `${(row.totalJ / row.correct).toFixed(1)} J` : 'UNDEFINED';
                      return (
                        <tr key={row.label} className="hover:bg-slate-900/40">
                          <td className="px-4 py-2 font-sans font-semibold text-white">{row.label}</td>
                          <td className="px-4 py-2 text-slate-300">{row.correct}/{row.verified}</td>
                          <td className="px-4 py-2 text-amber-300">{row.unverified}</td>
                          <td className="px-4 py-2 text-emerald-400 font-bold">{acc}</td>
                          <td className="px-4 py-2 text-rose-300">{row.totalJ !== null ? `${row.totalJ.toFixed(1)} J` : 'UNAVAILABLE'}</td>
                          <td className="px-4 py-2 text-emerald-300">{catEcpc}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {ecpcJoules === null && (
            <div className="flex items-center gap-2 text-xs text-amber-300 bg-amber-950/40 border border-amber-500/30 p-3 rounded-xl">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>
                ECPC (Gross/Incremental) and Energy per Output Token across Correct Responses are explicitly undefined when accuracy is 0% or unverified (never returns 0 J for failed answers).
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
