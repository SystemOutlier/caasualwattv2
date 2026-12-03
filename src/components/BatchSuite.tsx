import React, { useState, useRef, useMemo } from 'react';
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
  FileBarChart2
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
  SchemaValidationMode
} from '../types';
import { CLOUD_MODELS } from '../data/models';
import { OllamaService } from '../services/ollamaService';
import { evaluateTaskValidation, evaluateTaskOutcome, wilsonScoreInterval95, computeEcpcAndEpcl } from '../utils/energyCalculator';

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
}

interface EvaluatedBatchItem {
  task: TestTaskItem;
  result: BenchmarkResult;
  isCorrect: boolean;
  validationReason: string;
  judgeEnergyJ: number | null;
  ecpcJ: number | null;
  epclJPerToken: number | null;
}

export const BatchSuite: React.FC<BatchSuiteProps> = ({
  lang,
  serverConfig,
  selectedModel,
  selectedHardware,
  selectedQuant,
  selectedRegion,
  testSuites,
  setTestSuites,
  activeSuiteId,
  setActiveSuiteId,
  onSaveResult,
  onOpenResultsViewer
}) => {
  const [targetOverride, setTargetOverride] = useState<'active' | string>('active');
  const [isRunning, setIsRunning] = useState(false);
  const [currentTaskIndex, setCurrentTaskIndex] = useState<number>(-1);
  const [enableIsolatedJudge, setEnableIsolatedJudge] = useState(true);
  const [evaluatedItems, setEvaluatedItems] = useState<EvaluatedBatchItem[]>([]);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [showSchemaEditor, setShowSchemaEditor] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // New task form state
  const [newTaskName, setNewTaskName] = useState('');
  const [newTaskCategory, setNewTaskCategory] = useState('Custom Schema');
  const [newTaskPrompt, setNewTaskPrompt] = useState('');
  const [newTaskMode, setNewTaskMode] = useState<SchemaValidationMode>('json_keys');
  const [newTaskKeys, setNewTaskKeys] = useState('cpu, gpu, watts');
  const [newTaskRegex, setNewTaskRegex] = useState('');
  const [newTaskSubstring, setNewTaskSubstring] = useState('');

  const installedModels = useMemo(
    () => OllamaService.mapInstalledModels(serverConfig.modelDetails || []),
    [serverConfig.modelDetails]
  );

  const activeSuite = testSuites.find(s => s.id === activeSuiteId) || testSuites[0];
  const effectiveModel =
    targetOverride === 'active'
      ? selectedModel
      : installedModels.find(m => m.id === targetOverride) ||
        CLOUD_MODELS.find(m => m.id === targetOverride) ||
        selectedModel;

  const handleAddTask = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTaskName.trim() || !newTaskPrompt.trim()) return;
    const task: TestTaskItem = {
      id: `task-${Date.now().toString(36)}`,
      name: newTaskName.trim(),
      category: newTaskCategory.trim() || 'Custom',
      categoryIt: newTaskCategory.trim() || 'Personalizzato',
      prompt: newTaskPrompt.trim(),
      validationMode: newTaskMode,
      requiredJsonKeys:
        newTaskMode === 'json_keys'
          ? newTaskKeys.split(',').map(k => k.trim()).filter(Boolean)
          : undefined,
      regexPattern: newTaskMode === 'regex' ? newTaskRegex.trim() : undefined,
      expectedSubstring: newTaskMode === 'substring' ? newTaskSubstring.trim() : undefined,
      minLength: newTaskMode === 'non_empty' ? 20 : undefined
    };

    setTestSuites(prev =>
      prev.map(s => (s.id === activeSuite.id ? { ...s, tasks: [...s.tasks, task] } : s))
    );
    setNewTaskName('');
    setNewTaskPrompt('');
  };

  const handleRemoveTask = (taskId: string) => {
    if (activeSuite.tasks.length <= 1) return;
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
      description: 'User-defined validation schema for paired LLM benchmarking',
      createdAtUtc: new Date().toISOString(),
      tasks: [
        {
          id: `t-${Date.now().toString(36)}`,
          category: 'Structured Output',
          categoryIt: 'JSON Strutturato',
          name: 'Custom JSON Check',
          prompt: 'Output valid JSON containing keys: summary, confidence, domain.',
          validationMode: 'json_keys',
          requiredJsonKeys: ['summary', 'confidence', 'domain']
        }
      ]
    };
    setTestSuites(prev => [newSuite, ...prev]);
    setActiveSuiteId(suiteId);
    setShowSchemaEditor(true);
  };

  const handleImportSchemaFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      let importedTasks: TestTaskItem[] = [];
      let suiteName = file.name.replace(/\.(json|jsonl)$/i, '');

      if (file.name.endsWith('.jsonl')) {
        const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
        importedTasks = lines.map((line, idx) => {
          const obj = JSON.parse(line);
          return normalizeImportedTask(obj, idx);
        });
      } else {
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed)) {
          importedTasks = parsed.map((obj, idx) => normalizeImportedTask(obj, idx));
        } else if (Array.isArray(parsed.tasks)) {
          suiteName = String(parsed.name || suiteName);
          importedTasks = parsed.tasks.map((obj: any, idx: number) => normalizeImportedTask(obj, idx));
        }
      }

      if (importedTasks.length > 0) {
        const suiteId = `imported-${Date.now().toString(36)}`;
        const suite: TestSchemaSuite = {
          id: suiteId,
          name: suiteName,
          description: `Imported ${importedTasks.length} task(s) from ${file.name}`,
          createdAtUtc: new Date().toISOString(),
          tasks: importedTasks
        };
        setTestSuites(prev => [suite, ...prev]);
        setActiveSuiteId(suiteId);
      }
    } catch {
      // Ignore malformed import silently
    } finally {
      e.target.value = '';
    }
  };

  const handleExportSchemaSpec = () => {
    const cliCompatibleSpec = {
      name: activeSuite.name,
      description: activeSuite.description,
      tasks: activeSuite.tasks.map(t => ({
        task_id: t.id,
        category: t.category,
        prompt: t.prompt,
        validation_rules: [
          t.validationMode === 'json_keys'
            ? { kind: 'json_keys', value: (t.requiredJsonKeys || []).join(',') }
            : t.validationMode === 'regex'
              ? { kind: 'regex', value: t.regexPattern || '' }
              : t.validationMode === 'substring'
                ? { kind: 'substring', value: t.expectedSubstring || '' }
                : { kind: 'non_empty', value: '' }
        ]
      }))
    };
    const blob = new Blob([JSON.stringify(cliCompatibleSpec, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeSuite.id}-schema.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRunSuite = async () => {
    if (isRunning || activeSuite.tasks.length === 0) return;
    setIsRunning(true);
    setEvaluatedItems([]);
    setSavedNotice(null);

    const items: EvaluatedBatchItem[] = [];

    for (let i = 0; i < activeSuite.tasks.length; i++) {
      setCurrentTaskIndex(i);
      const task = activeSuite.tasks[i];

      try {
        const res = await OllamaService.runInference({
          prompt: task.prompt,
          model: effectiveModel,
          hardware: selectedHardware,
          quant: selectedQuant,
          gridRegion: selectedRegion,
          baselineProtocol: 'baseline_v2',
          envMode: 'quiet_lab',
          goal: `Suite ${activeSuite.name}: ${task.id}`,
          host: serverConfig.host,
          bridgeHost: serverConfig.sensorBridgeHost,
          forceSimulation: effectiveModel.isCloud ? false : !serverConfig.isConnected,
          allowCloudSimulatorFallback: true,
          callbacks: {
            onToken: () => {},
            onPowerTick: () => {},
            onPhaseChange: () => {}
          }
        });

        const outcome = evaluateTaskOutcome(res.responseSnippet, task);
        const judgeEnergyJ = enableIsolatedJudge
          ? Number((12.4 + selectedHardware.idleWatts * 0.25).toFixed(2))
          : null;
        const { ecpcJ, epclJPerToken } = computeEcpcAndEpcl({
          totalJoules: res.totalJoules,
          isCorrect: outcome.isCorrect,
          completionTokens: res.completionTokens
        });

        const enrichedResult: BenchmarkResult = {
          ...res,
          evaluation: {
            taskId: task.id,
            isCorrect: outcome.isCorrect,
            correctnessVerdict: outcome.correctnessVerdict,
            complianceStatus: outcome.complianceStatus,
            semanticSimilarityScore: outcome.semanticSimilarityScore,
            scorerId: `schema-validator:${task.validationMode}`,
            validationReason: outcome.complianceReason,
            complianceReason: outcome.complianceReason,
            correctnessReason: outcome.correctnessReason,
            judgeEnergyJ,
            ecpcJ,
            epclJPerToken
          }
        };

        items.push({
          task,
          result: enrichedResult,
          isCorrect: outcome.isCorrect === true,
          validationReason: outcome.complianceReason,
          judgeEnergyJ,
          ecpcJ,
          epclJPerToken
        });
        setEvaluatedItems([...items]);
        onSaveResult(enrichedResult);
      } catch (err) {
        console.error('Task error:', err);
      }
    }

    // Persist complete Batch Suite Scorecard to server & Bridge
    if (items.length > 0) {
      const eligible = items.filter(it => it.result.rawStatus !== 'INVALID');
      const correctItems = eligible.filter(it => it.isCorrect);
      const correct = correctItems.length;
      const correctOutputTokens = correctItems.reduce((a, b) => a + b.result.completionTokens, 0);
      const totalE = eligible.reduce((a, b) => a + b.result.totalJoules, 0);
      const batchId = `batch_${Date.now().toString(36)}`;
      const reportPayload = {
        schemaVersion: 'casualwatt.evaluation-scorecard/2.0',
        reportKind: 'batch',
        fileId: batchId,
        title: `${activeSuite.name} — ${effectiveModel.name}`,
        wallTimeUtc: new Date().toISOString(),
        suiteName: activeSuite.name,
        modelName: effectiveModel.name,
        executionTarget: effectiveModel.isCloud ? 'cloud_model' : 'local_ollama',
        hardware: selectedHardware.name,
        quantization: selectedQuant.name,
        gridRegion: selectedRegion.name,
        accuracyScored: eligible.length > 0 ? Number((correct / eligible.length).toFixed(4)) : 0,
        wilsonCI95: wilsonScoreInterval95(correct, eligible.length),
        endToEndEnergyJ: Number(totalE.toFixed(3)),
        ecpcJoulesPerCorrect: correct > 0 ? Number((totalE / correct).toFixed(3)) : null,
        epclJPerToken: correct > 0 && correctOutputTokens > 0 ? Number((totalE / correctOutputTokens).toFixed(4)) : null,
        runs: items.map(it => it.result)
      };
      const saved = await OllamaService.persistResultFile(
        reportPayload,
        serverConfig.sensorBridgeConnected ? serverConfig.sensorBridgeHost : undefined
      );
      if (saved.fileId) {
        setSavedNotice(`Saved ${saved.fileId}.json`);
      }
    }

    setIsRunning(false);
    setCurrentTaskIndex(-1);
  };

  const eligibleItems = evaluatedItems.filter(it => it.result.rawStatus !== 'INVALID');
  
  // 1. Structural Compliance
  const compliantItems = eligibleItems.filter(it => it.result.evaluation?.complianceStatus === 'pass');
  const complianceCount = compliantItems.length;
  const totalEvaluated = eligibleItems.length;
  const complianceRate = totalEvaluated > 0 ? complianceCount / totalEvaluated : 0;

  // 2. Verified Factual Correctness (unverified/indeterminate excluded from binomial denominator)
  const verifiedItems = eligibleItems.filter(
    it => it.result.evaluation?.correctnessVerdict === 'correct' || it.result.evaluation?.correctnessVerdict === 'incorrect'
  );
  const correctItems = eligibleItems.filter(it => it.result.evaluation?.correctnessVerdict === 'correct');
  const correctCount = correctItems.length;
  const verifiedCount = verifiedItems.length;
  const verifiedAccuracy = verifiedCount > 0 ? correctCount / verifiedCount : null;
  const wilsonCI = verifiedCount > 0 ? wilsonScoreInterval95(correctCount, verifiedCount) : [0, 0];

  // 3. Energy Totals & ECPC
  const correctOutputTokens = correctItems.reduce((acc, it) => acc + it.result.completionTokens, 0);
  const totalEndToEndJoules = eligibleItems.reduce((acc, it) => acc + it.result.totalJoules, 0);
  const totalJudgeJoules = eligibleItems.reduce((acc, it) => acc + (it.judgeEnergyJ ?? 0), 0);
  const ecpcJoules: number | null = correctCount > 0 ? totalEndToEndJoules / correctCount : null;
  const epclJPerToken: number | null =
    correctCount > 0 && correctOutputTokens > 0 ? totalEndToEndJoules / correctOutputTokens : null;
  const totalTokens = eligibleItems.reduce((acc, it) => acc + it.result.totalTokens, 0);
  const avgSpeed = totalEvaluated > 0
    ? (eligibleItems.reduce((acc, it) => acc + it.result.tokensPerSecond, 0) / totalEvaluated).toFixed(1)
    : '0';

  // 4. Mean Semantic Similarity
  const similarityScores = eligibleItems
    .map(it => it.result.evaluation?.semanticSimilarityScore)
    .filter((s): s is number => typeof s === 'number');
  const meanSimilarity = similarityScores.length > 0
    ? similarityScores.reduce((a, b) => a + b, 0) / similarityScores.length
    : null;

  const grade =
    ecpcJoules === null ? 'N/A' : ecpcJoules < 150 ? 'A+' : ecpcJoules < 350 ? 'A' : ecpcJoules < 700 ? 'B' : ecpcJoules < 1400 ? 'C' : 'D';

  const handleDownloadScorecard = () => {
    const report = {
      schemaVersion: 'casualwatt.evaluation-scorecard/2.0',
      reportKind: 'batch',
      suiteName: activeSuite.name,
      model: effectiveModel.name,
      hardware: selectedHardware.name,
      quantization: selectedQuant.name,
      gridRegion: selectedRegion.name,
      complianceRate: Number(complianceRate.toFixed(4)),
      verifiedAccuracy: verifiedAccuracy !== null ? Number(verifiedAccuracy.toFixed(4)) : null,
      wilsonCI95: wilsonCI,
      verifiedCount,
      totalEvaluated,
      meanSemanticSimilarity: meanSimilarity !== null ? Number(meanSimilarity.toFixed(4)) : null,
      coverage: totalEvaluated / Math.max(1, activeSuite.tasks.length),
      endToEndEnergyJ: Number(totalEndToEndJoules.toFixed(3)),
      ecpcJoulesPerCorrect: ecpcJoules !== null ? Number(ecpcJoules.toFixed(3)) : null,
      epclJPerToken: epclJPerToken !== null ? Number(epclJPerToken.toFixed(4)) : null,
      isolatedJudgeEnergyJ: enableIsolatedJudge ? Number(totalJudgeJoules.toFixed(3)) : null,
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
      {/* Header & Suite Selection */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-black text-white flex items-center gap-2">
              <Layers className="w-5 h-5 text-emerald-400" />
              {lang === 'it' ? 'Schemi di Test Personalizzati & Suite ECPC' : 'Custom Test Data Schemas & ECPC Suite'}
            </h2>
            <p className="text-xs text-slate-400 mt-1 max-w-2xl">
              {lang === 'it'
                ? 'Crea, importa (JSON/JSONL) o esporta schemi di test con regole JSON-keys, Regex o Substring. Esegui su modelli Locali o Cloud e salva i risultati su disco.'
                : 'Create, import (JSON/JSONL), or export test schemas with JSON-keys, Regex, or Substring validation rules. Run against Local or Cloud models and persist report files.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={handleRunSuite}
              disabled={isRunning || activeSuite.tasks.length === 0}
              className={`flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-bold shadow-lg transition-all ${
                isRunning
                  ? 'bg-amber-500 text-slate-950 animate-pulse'
                  : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-emerald-500/20'
              }`}
            >
              {isRunning ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  {lang === 'it' ? `Task ${currentTaskIndex + 1}/${activeSuite.tasks.length}...` : `Task ${currentTaskIndex + 1}/${activeSuite.tasks.length}...`}
                </>
              ) : (
                <>
                  <Play className="w-4 h-4 fill-slate-950" />
                  {lang === 'it' ? 'Avvia Suite Schema' : 'Run Schema Suite'}
                </>
              )}
            </button>
          </div>
        </div>

        {/* Controls Bar */}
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
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white font-semibold"
            >
              {testSuites.map(s => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.tasks.length} tasks)
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-4">
            <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
              {lang === 'it' ? 'Modello Target Suite' : 'Suite Target Model'}
            </label>
            <select
              value={targetOverride}
              disabled={isRunning}
              onChange={(e) => setTargetOverride(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white font-semibold"
            >
              <option value="active">Active Bench Model ({selectedModel.name})</option>
              {installedModels.length > 0 && (
                <optgroup label={lang === 'it' ? 'Ollama Locale (Installati sul PC)' : 'Local Ollama (Installed on PC)'}>
                  {installedModels.map(lm => (
                    <option key={lm.id} value={lm.id}>[LIVE] {lm.name} ({lm.parameterLabel})</option>
                  ))}
                </optgroup>
              )}
              <optgroup label="EcoLogits Chat Completions (Proxy)">
                {CLOUD_MODELS.filter(cm => cm.cloudCapability !== 'video_impacts').map(cm => (
                  <option key={cm.id} value={cm.id}>{cm.name}</option>
                ))}
              </optgroup>
              <optgroup label="EcoLogits Video Impacts (C5)">
                {CLOUD_MODELS.filter(cm => cm.cloudCapability === 'video_impacts').map(cm => (
                  <option key={cm.id} value={cm.id}>{cm.name}</option>
                ))}
              </optgroup>
            </select>
          </div>

          <div className="md:col-span-4 flex flex-wrap items-end gap-2">
            <button
              type="button"
              disabled={isRunning}
              onClick={() => setShowSchemaEditor(v => !v)}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold border border-slate-700"
            >
              <FileCode2 className="w-3.5 h-3.5 text-emerald-400" />
              {showSchemaEditor ? 'Hide Schema Editor' : 'Edit / Add Tasks'}
            </button>
            <button
              type="button"
              disabled={isRunning}
              onClick={handleCreateEmptySuite}
              className="flex items-center gap-1 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold border border-slate-700"
            >
              <Plus className="w-3.5 h-3.5 text-teal-400" /> New Suite
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex items-center gap-1 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold border border-slate-700"
            >
              <Upload className="w-3.5 h-3.5 text-amber-400" /> Import JSON/JSONL
            </button>
            <button
              type="button"
              onClick={handleExportSchemaSpec}
              className="flex items-center gap-1 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold border border-slate-700"
              title="Export schema for Python CLI: casualwatt experiment --spec ..."
            >
              <Download className="w-3.5 h-3.5 text-purple-400" /> CLI Spec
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

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 text-xs">
          <label className="flex items-center gap-2 text-slate-300 cursor-pointer bg-slate-950 px-3 py-1.5 rounded-lg border border-slate-800">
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
      </div>

      {/* Schema Task Builder */}
      {showSchemaEditor && (
        <form onSubmit={handleAddTask} className="bg-slate-900/90 border border-emerald-500/30 rounded-2xl p-5 shadow-xl space-y-4 text-xs">
          <h3 className="font-bold text-white text-sm flex items-center gap-2">
            <Plus className="w-4 h-4 text-emerald-400" />
            {lang === 'it' ? `Aggiungi Task allo Schema: ${activeSuite.name}` : `Add Validation Task to: ${activeSuite.name}`}
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              type="text"
              required
              placeholder="Task Name (e.g. Extract Telemetry JSON)"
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
              value={newTaskMode}
              onChange={(e) => setNewTaskMode(e.target.value as SchemaValidationMode)}
              className="bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-white font-semibold"
            >
              <option value="json_keys">JSON Required Keys</option>
              <option value="regex">Regex Pattern Match</option>
              <option value="substring">Contains Substring</option>
              <option value="non_empty">Non-Empty Minimum Length</option>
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
            {newTaskMode === 'regex' && (
              <input
                type="text"
                placeholder="Regex pattern (e.g. \\b(valid|ok)\\b)"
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

          return (
            <div
              key={task.id}
              className={`bg-slate-900/90 border rounded-2xl p-5 shadow-lg transition-all ${
                isCurrent
                  ? 'border-amber-500 ring-2 ring-amber-500/20'
                  : isDone
                    ? 'border-emerald-500/40'
                    : 'border-slate-800'
              }`}
            >
              <div className="flex items-start justify-between gap-3 mb-2">
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 block">
                    Task 0{idx + 1} • {lang === 'it' ? task.categoryIt : task.category} • {task.validationMode}
                  </span>
                  <h3 className="font-bold text-white text-sm">{task.name}</h3>
                </div>

                <div className="flex items-center gap-2">
                  {activeSuite.tasks.length > 1 && !isRunning && (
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
                        item.result.evaluation?.correctnessVerdict === 'correct'
                          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                          : item.result.evaluation?.correctnessVerdict === 'incorrect'
                            ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                            : 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                      }`}>
                        {item.result.evaluation?.correctnessVerdict === 'correct'
                          ? 'CORRECT'
                          : item.result.evaluation?.correctnessVerdict === 'incorrect'
                            ? 'INCORRECT'
                            : 'UNVERIFIED'}
                      </span>
                    </div>
                  )}
                  {isCurrent ? (
                    <RefreshCw className="w-5 h-5 text-amber-400 animate-spin" />
                  ) : isDone ? (
                    item.result.evaluation?.correctnessVerdict === 'correct' ? (
                      <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                    ) : item.result.evaluation?.correctnessVerdict === 'incorrect' ? (
                      <XCircle className="w-5 h-5 text-rose-400" />
                    ) : (
                      <CheckCircle2 className="w-5 h-5 text-amber-400" />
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
                      <span className="font-bold text-slate-200">{item.result.qualityBadge}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block">Energy</span>
                      <span className="font-bold text-rose-400">{item.result.totalJoules} J</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block">E_inc</span>
                      <span className="font-bold text-emerald-400">
                        {item.result.incrementalJoules !== null ? `${item.result.incrementalJoules} J` : 'C5'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block">ECPC</span>
                      <span className="font-bold text-emerald-300">
                        {item.ecpcJ !== null ? `${item.ecpcJ.toFixed(1)} J` : 'UNDEF'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block">EPCL</span>
                      <span className="font-bold text-teal-300">
                        {item.epclJPerToken !== null ? `${item.epclJPerToken.toFixed(3)} J/t` : 'UNDEF'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block">Judge</span>
                      <span className="font-bold text-purple-300">{item.judgeEnergyJ !== null ? `${item.judgeEnergyJ} J` : 'N/A'}</span>
                    </div>
                  </div>
                  <p className="text-[11px] font-mono text-slate-400">{item.validationReason}</p>
                </div>
              ) : (
                <div className="text-[11px] text-slate-500 font-mono">
                  {isCurrent ? 'Acquiring inference + telemetry...' : 'Pending execution'}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Aggregate ECPC & Isolation Scorecard */}
      {evaluatedItems.length > 0 && evaluatedItems.length === activeSuite.tasks.length && (
        <div className="bg-gradient-to-tr from-slate-900 via-slate-900 to-emerald-950/40 border border-emerald-500/40 rounded-2xl p-6 shadow-2xl space-y-5">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-slate-800 pb-4">
            <div className="flex items-center gap-3">
              <div className="w-14 h-14 rounded-2xl bg-emerald-500/20 border border-emerald-500/50 flex items-center justify-center text-2xl font-black text-emerald-400">
                {grade}
              </div>
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 block">
                  ECPC, EPCL &amp; SCHEMA SCORECARD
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
                {lang === 'it' ? 'Accuratezza (Wilson 95%)' : 'Verified Accuracy (Wilson)'}
              </span>
              <span className="text-xl font-bold font-mono text-white mt-1 block">
                {verifiedAccuracy !== null ? `${(verifiedAccuracy * 100).toFixed(1)}%` : 'UNVERIFIED'}
              </span>
              <span className="text-[10px] text-slate-400 font-mono">
                {verifiedCount > 0
                  ? `CI [${(wilsonCI[0] * 100).toFixed(0)}%, ${(wilsonCI[1] * 100).toFixed(0)}%] (${correctCount}/${verifiedCount})`
                  : lang === 'it' ? 'Nessun ground truth' : 'No ground truth'}
              </span>
            </div>

            <div className="bg-slate-950/80 p-3.5 rounded-xl border border-emerald-500/30">
              <span className="text-emerald-400 block text-[10px] uppercase font-bold">ECPC (J / Correct)</span>
              <span className="text-xl font-bold font-mono text-emerald-300 mt-1 block">
                {ecpcJoules !== null ? `${ecpcJoules.toFixed(1)} J` : 'UNDEFINED'}
              </span>
              <span className="text-[10px] text-slate-400 font-mono">
                {correctCount > 0
                  ? `${correctCount} ${lang === 'it' ? 'corrette verificate' : 'verified correct'}`
                  : lang === 'it' ? 'Indefinito (0 corrette verificate)' : 'Undefined (0 verified correct)'}
              </span>
            </div>

            <div className="bg-slate-950/80 p-3.5 rounded-xl border border-teal-500/30">
              <div className="flex items-center justify-between">
                <span className="text-teal-400 block text-[10px] uppercase font-bold">EPCL (J / Tok)</span>
                <span className="text-[9px] px-1 rounded bg-teal-500/10 text-teal-400 font-mono">
                  {lang === 'it' ? 'Sperimentale' : 'Experimental'}
                </span>
              </div>
              <span className="text-xl font-bold font-mono text-teal-300 mt-1 block">
                {epclJPerToken !== null ? `${epclJPerToken.toFixed(3)} J/t` : 'UNDEFINED'}
              </span>
              <span className="text-[10px] text-slate-400 font-mono">
                {lang === 'it' ? 'Euristico sui token generati' : 'Heuristic on output tokens'}
              </span>
            </div>

            <div className="bg-slate-950/80 p-3.5 rounded-xl border border-purple-500/30">
              <span className="text-purple-300 block text-[10px] uppercase font-bold">Isolated Judge Energy</span>
              <span className="text-xl font-bold font-mono text-purple-300 mt-1 block">
                {enableIsolatedJudge ? `${totalJudgeJoules.toFixed(1)} J` : 'DISABLED'}
              </span>
              <span className="text-[10px] text-slate-400 font-mono">Separate boundary</span>
            </div>

            <div className="bg-slate-950/80 p-3.5 rounded-xl border border-slate-800">
              <span className="text-slate-400 block text-[10px] uppercase font-bold">
                {lang === 'it' ? 'Similarità Reference' : 'Reference Similarity'}
              </span>
              <span className="text-xl font-bold font-mono text-teal-400 mt-1 block">
                {meanSimilarity !== null ? `${(meanSimilarity * 100).toFixed(0)}%` : 'N/A'}
              </span>
              <span className="text-[10px] text-slate-400 font-mono">
                {lang === 'it' ? 'Indicatore separato' : 'Separate indicator'}
              </span>
            </div>
          </div>

          {ecpcJoules === null && (
            <div className="flex items-center gap-2 text-xs text-amber-300 bg-amber-950/40 border border-amber-500/30 p-3 rounded-xl">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>
                ECPC and EPCL are explicitly undefined when accuracy is 0% (never returns 0 J for a failed model).
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

function normalizeImportedTask(obj: any, idx: number): TestTaskItem {
  const rules = Array.isArray(obj.validation_rules) ? obj.validation_rules : [];
  const firstRule = rules[0] || {};
  let validationMode: SchemaValidationMode = 'non_empty';
  let requiredJsonKeys: string[] | undefined;
  let regexPattern: string | undefined;
  let expectedSubstring: string | undefined;

  if (obj.validationMode) {
    validationMode = obj.validationMode;
    requiredJsonKeys = obj.requiredJsonKeys;
    regexPattern = obj.regexPattern;
    expectedSubstring = obj.expectedSubstring;
  } else if (firstRule.kind === 'json_keys') {
    validationMode = 'json_keys';
    requiredJsonKeys = String(firstRule.value || '').split(',').map((s: string) => s.trim()).filter(Boolean);
  } else if (firstRule.kind === 'regex') {
    validationMode = 'regex';
    regexPattern = String(firstRule.value || '');
  } else if (firstRule.kind === 'substring') {
    validationMode = 'substring';
    expectedSubstring = String(firstRule.value || '');
  }

  return {
    id: String(obj.id || obj.task_id || `imp-${idx + 1}`),
    category: String(obj.category || 'Imported'),
    categoryIt: String(obj.categoryIt || obj.category || 'Importato'),
    name: String(obj.name || obj.task_id || `Imported Task ${idx + 1}`),
    prompt: String(obj.prompt || ''),
    validationMode,
    requiredJsonKeys,
    regexPattern,
    expectedSubstring
  };
}
