import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Sliders,
  Plus,
  Trash2,
  Zap,
  Gauge,
  Award,
  HardDrive,
  BarChart3,
  Cloud,
  Sparkles,
  Play,
  RefreshCw,
  FileBarChart2,
  Save,
  Square
} from 'lucide-react';
import {
  OllamaModelInfo,
  HardwareProfile,
  QuantizationLevel,
  CarbonGridRegion,
  Language,
  OllamaServerConfig,
  TestSchemaSuite,
  BenchmarkResult,
  ComparisonCandidateSummary,
  ComparisonExperimentReport
} from '../types';
import { CLOUD_MODELS, ECOLOGITS_SIMULATION_MODELS } from '../data/models';
import { QUANTIZATION_LEVELS, resolveQuantForModel } from '../data/quantization';
import { ExecutionTerminal, TerminalLogEntry, type TerminalProgressState } from './ExecutionTerminal';
import { ExecutionModeAdvisory } from './ExecutionModeAdvisory';
import {
  calculateModelMemoryGB,
  estimateTokenSpeed,
  calculatePowerDrawWatts,
  computePartitionedParetoFrontiers,
  evaluateTaskOutcomeAsync,
  computeEcpcMetrics,
  computeEcpcDistributionStats,
  computeMaefBatchSummary,
  isRunEnergyEligible,
  worstRawQualityStatus,
  mapRawStatusToUiBadge,
  ALGORITHM_VERSION,
  BASELINE_PROTOCOL_VERSION,
  VALIDATOR_VERSION
} from '../utils/energyCalculator';
import { OllamaService } from '../services/ollamaService';
import { TRANSLATIONS } from '../data/translations';

interface ModelComparatorProps {
  lang: Language;
  serverConfig: OllamaServerConfig;
  selectedHardware: HardwareProfile;
  selectedRegion: CarbonGridRegion;
  testSuites: TestSchemaSuite[];
  onSaveResult: (res: BenchmarkResult) => void;
  onOpenResultsViewer: () => void;
}

interface ComparisonSlot {
  id: string;
  model: OllamaModelInfo;
  estimatedAccuracy: number;
  coverage: number;
}

export const ModelComparator: React.FC<ModelComparatorProps> = ({
  lang,
  serverConfig,
  selectedHardware,
  selectedRegion,
  testSuites,
  onSaveResult,
  onOpenResultsViewer
}) => {
  const t = TRANSLATIONS[lang];
  const [projectedTokens, setProjectedTokens] = useState<number>(1_000_000);
  const [selectedSuiteId, setSelectedSuiteId] = useState<string>(testSuites[0]?.id || '');
  const [replicates, setReplicates] = useState<number>(1);
  const [isRunningComparison, setIsRunningComparison] = useState(false);
  const [progressText, setProgressText] = useState<string>('');
  const [liveReport, setLiveReport] = useState<ComparisonExperimentReport | null>(null);
  const [savedFileNotice, setSavedFileNotice] = useState<string | null>(null);

  const [terminalLogs, setTerminalLogs] = useState<TerminalLogEntry[]>([]);
  const [comparisonProgress, setComparisonProgress] = useState<TerminalProgressState | null>(null);
  const abortComparisonRef = useRef(false);
  const addLog = (level: TerminalLogEntry['level'], message: string, detail?: string) => {
    const timestamp = new Date().toTimeString().split(' ')[0] + '.' + String(Date.now() % 1000).padStart(3, '0');
    setTerminalLogs(prev => [...prev, { id: Math.random().toString(36).slice(2, 9), timestamp, level, message, detail }]);
  };

  const installedModels = useMemo(
    () => OllamaService.mapInstalledModels(serverConfig.modelDetails || []),
    [serverConfig.modelDetails]
  );
  const allModelsPool = useMemo(
    () => [...installedModels, ...CLOUD_MODELS, ...ECOLOGITS_SIMULATION_MODELS],
    [installedModels]
  );

  const [slots, setSlots] = useState<ComparisonSlot[]>(() => {
    const initialModels: OllamaModelInfo[] = [];
    if (installedModels[0]) initialModels.push(installedModels[0]);
    if (CLOUD_MODELS[0]) initialModels.push(CLOUD_MODELS[0]);
    if (CLOUD_MODELS[1] && initialModels.length < 3) initialModels.push(CLOUD_MODELS[1]);
    return initialModels.map((model, idx) => ({
      id: `slot-${idx + 1}`,
      model,
      estimatedAccuracy: 0.5,
      coverage: 1.0
    }));
  });

  const injectedInstalledRef = useRef(false);
  useEffect(() => {
    if (injectedInstalledRef.current || installedModels.length === 0 || liveReport) return;
    injectedInstalledRef.current = true;
    const firstLocal = installedModels[0];
    setSlots(prev => {
      if (prev.some(s => !s.model.isCloud && s.model.isInstalledOnOllama)) return prev;
      const localSlot: ComparisonSlot = {
        id: 'slot-local-1',
        model: firstLocal,
        estimatedAccuracy: 0.5,
        coverage: 1.0
      };
      return [localSlot, ...prev.slice(0, 2)];
    });
  }, [installedModels, liveReport]);

  const activeSuite = testSuites.find(s => s.id === selectedSuiteId) || testSuites[0];

  const handleAddModel = () => {
    if (slots.length >= 4 || allModelsPool.length === 0) return;
    const remaining = allModelsPool.find(m => !slots.some(s => s.model.id === m.id)) || allModelsPool[0];
    setSlots([
      ...slots,
      {
        id: `slot-${Date.now()}`,
        model: remaining,
        estimatedAccuracy: 0.5,
        coverage: 1.0
      }
    ]);
  };

  const handleRemoveSlot = (id: string) => {
    if (slots.length <= 1) return;
    setSlots(slots.filter(s => s.id !== id));
  };

  const handleUpdateSlot = (id: string, updates: Partial<ComparisonSlot>) => {
    setSlots(slots.map(s => (s.id === id ? { ...s, ...updates } : s)));
  };

  const handleRunLiveComparison = async () => {
    if (isRunningComparison || !activeSuite || activeSuite.tasks.length === 0) return;
    abortComparisonRef.current = false;
    setIsRunningComparison(true);
    setLiveReport(null);
    setSavedFileNotice(null);
    setTerminalLogs([]);

    const totalSteps = slots.length * activeSuite.tasks.length * replicates;
    let step = 0;
    let doneSteps = 0;
    let passedSteps = 0;
    let failedSteps = 0;

    setComparisonProgress({
      done: 0,
      total: totalSteps,
      label:
        lang === 'it'
          ? `Avvio confronto Pareto "${activeSuite.name}" (${totalSteps} run)...`
          : `Starting Pareto comparison "${activeSuite.name}" (${totalSteps} runs)...`,
      passed: 0,
      failed: 0
    });
    addLog(
      'info',
      `START Confronto multi-modello Pareto: "${activeSuite.name}" (${totalSteps} run)`,
      `Modelli: ${slots.map(s => s.model.name).join(', ')} • Repliche: ${replicates}`
    );

    const allRuns: BenchmarkResult[] = [];
    const bySlot = new Map<string, BenchmarkResult[]>();
    slots.forEach(s => bySlot.set(s.id, []));

    for (let rep = 1; rep <= replicates; rep++) {
      if (abortComparisonRef.current) break;
      for (const task of activeSuite.tasks) {
        if (abortComparisonRef.current) break;
        for (const slot of slots) {
          if (abortComparisonRef.current) break;
          step++;
          const label = `Rep ${rep}/${replicates} • ${slot.model.name} • ${task.name} (${step}/${totalSteps})`;
          setProgressText(label);
          setComparisonProgress({
            done: doneSteps,
            total: totalSteps,
            label,
            passed: passedSteps,
            failed: failedSteps
          });

          const q = resolveQuantForModel(slot.model);
          addLog('info', `[${String(step).padStart(2, '0')}/${totalSteps}] RUN ${slot.model.name} · ${task.id}`, `Task: ${task.name} • Replicate ${rep}/${replicates} • Quant: ${q.id}`);

          try {
            const res = await OllamaService.runInference({
              prompt: task.prompt,
              model: slot.model,
              hardware: selectedHardware,
              quant: q,
              gridRegion: selectedRegion,
              baselineProtocol: 'baseline_v2',
              envMode: 'quiet_lab',
              goal: `Paired Comparison (${activeSuite.name}) rep=${rep} task=${task.id}`,
              host: serverConfig.host,
              bridgeHost: serverConfig.sensorBridgeHost,
              forceSimulation: slot.model.isCloud ? false : !serverConfig.isConnected,
              allowCloudSimulatorFallback: false,
              callbacks: {
                onToken: () => {},
                onPowerTick: () => {},
                onPhaseChange: (newPhase) => {
                  addLog('phase', `[${slot.model.name} · ${task.id}] Fase → ${newPhase}`);
                }
              }
            });

            const outcome = await evaluateTaskOutcomeAsync(res.responseSnippet, task, {
              sandboxRunner: (p) => OllamaService.evaluateCodeInSandbox(p)
            });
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
            const enriched: BenchmarkResult = {
              ...res,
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
                judgeEnergyJ: null,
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

            allRuns.push(enriched);
            bySlot.get(slot.id)?.push(enriched);
            onSaveResult(enriched);

            doneSteps += 1;
            if (outcome.isCorrect === true) {
              passedSteps += 1;
            } else if (
              outcome.correctnessVerdict === 'incorrect' ||
              outcome.correctnessVerdict === 'partially_correct'
            ) {
              failedSteps += 1;
            }

            const grossLabel = res.totalJoules !== null ? `${res.totalJoules.toFixed(1)} J` : 'N/A';
            const incLabel = res.incrementalJoules !== null ? `${res.incrementalJoules.toFixed(1)} J` : 'N/A';
            const verdictTag =
              outcome.isCorrect === true
                ? 'PASS'
                : outcome.correctnessVerdict === 'incorrect'
                  ? 'FAIL'
                  : (outcome.correctnessVerdict || 'UNVERIFIED').toUpperCase();
            addLog(
              outcome.isCorrect === true ? 'success' : outcome.correctnessVerdict === 'incorrect' ? 'error' : 'warn',
              `[${String(doneSteps).padStart(2, '0')}/${totalSteps}] ${verdictTag} · ${slot.model.name} · ${task.id} (${res.totalDurationMs} ms)`,
              `Gross: ${grossLabel} | Inc: ${incLabel} | Tok: ${res.completionTokens} | ${outcome.correctnessReason || outcome.complianceReason}`
            );
            setComparisonProgress({
              done: doneSteps,
              total: totalSteps,
              label: `${slot.model.name} · ${task.id} → ${verdictTag}`,
              passed: passedSteps,
              failed: failedSteps
            });
          } catch (err) {
            doneSteps += 1;
            failedSteps += 1;
            const errMsg = err instanceof Error ? err.message : String(err);
            addLog(
              'error',
              `[${String(doneSteps).padStart(2, '0')}/${totalSteps}] ERROR · ${slot.model.name} · ${task.id}`,
              errMsg
            );
            setComparisonProgress({
              done: doneSteps,
              total: totalSteps,
              label: `${slot.model.name} · ${task.id} → ERROR`,
              passed: passedSteps,
              failed: failedSteps
            });
          }
        }
      }
    }

    const rawCandidates: Omit<ComparisonCandidateSummary, 'isOnFrontier'>[] = slots.map((slot) => {
      const slotRuns = bySlot.get(slot.id) || [];
      // MAEF v1.0.1: Quality Partition and Energy Partition are strictly independent
      const slotMaef = computeMaefBatchSummary(slotRuns);
      const correctRuns = slotRuns.filter(r => r.evaluation?.correctnessVerdict === 'correct');
      const correctCount = slotMaef.nCorrectL2 + slotMaef.nCorrectL4;
      const totalAttempts = slotMaef.nTotalAttempts;
      const hasGroundTruthTasks = activeSuite.tasks.some(t => t.evaluationMode === 'ground_truth');
      const accuracyScored = slotMaef.verifiedAccuracy;
      const coverage = hasGroundTruthTasks
        ? (slotMaef.scoringCoverageVerifiedAll ?? null)
        : (slotMaef.structuralComplianceRate ??
          (totalAttempts > 0 ? Number((slotMaef.nExecutedAttempts / totalAttempts).toFixed(4)) : null));
      const meanEnergyPerAttemptJ = slotMaef.meanEnergyPerAttemptJ;
      const ecpcGrossJ = slotMaef.ecpcGrossJ;
      const ecpcIncrementalJ = slotMaef.ecpcIncrementalJ;
      const perCorrectEcpcs = correctRuns
        .filter(r => isRunEnergyEligible(r))
        .map(r => r.evaluation?.ecpcGrossJ ?? r.evaluation?.ecpcJ)
        .filter((v): v is number => typeof v === 'number');
      const ecpcDist = computeEcpcDistributionStats(perCorrectEcpcs);
      const energyPerOutputTokenCorrectResponsesJ = slotMaef.energyPerOutputTokenCorrectResponsesJ;
      const meanLatencyMs = slotRuns.length > 0
        ? Math.round(slotRuns.reduce((a, b) => a + b.totalDurationMs, 0) / slotRuns.length)
        : 0;
      const meanTokensPerSec = slotRuns.length > 0
        ? Number((slotRuns.reduce((a, b) => a + b.tokensPerSecond, 0) / slotRuns.length).toFixed(1))
        : 0;
      const cloudEnergyRuns = slotRuns.filter(r => typeof r.cloudModelledEnergy?.joules === 'number');
      const cloudModelledJPerAttempt = cloudEnergyRuns.length > 0
        ? Number((cloudEnergyRuns.reduce((a, b) => a + (b.cloudModelledEnergy!.joules as number), 0) / cloudEnergyRuns.length).toFixed(2))
        : null;
      const netRuns = slotRuns.filter(r => r.networkEnergy?.joules !== null && r.networkEnergy?.joules !== undefined);
      const networkJPerAttempt = netRuns.length > 0
        ? Number((netRuns.reduce((a, b) => a + (b.networkEnergy?.joules ?? 0), 0) / netRuns.length).toFixed(4))
        : null;

      const q = resolveQuantForModel(slot.model);
      const domain =
        slotMaef.energyDomain ||
        slotRuns[0]?.grossEnergy.domain ||
        (slot.model.isCloud ? 'cloud_server' : 'simulated_physics');
      const energyMethod =
        slotMaef.energyMethod ||
        (slotMaef.energyAggregationReason === 'mixed_energy_method_or_domain'
          ? 'mixed_energy_method_or_domain'
          : slotRuns[0]?.grossEnergy.method || (slot.model.isCloud ? 'unavailable_cloud' : 'bandwidth-tdp-physics-model'));
      const aggRawStatus = worstRawQualityStatus(slotRuns.map(r => r.rawStatus));
      const aggQualityBadge = mapRawStatusToUiBadge(aggRawStatus);
      return {
        id: slot.id,
        label: slot.model.isCloud ? slot.model.name : `${slot.model.name} (${q.id})`,
        executionTarget: slot.model.isCloud ? 'cloud_model' : 'local_ollama',
        datasetId: activeSuite.id,
        datasetRevision: activeSuite.version || '1.0.0',
        split: 'suite',
        scorerId: 'deterministic-schema-suite',
        scorerVersion: VALIDATOR_VERSION,
        energyMethod,
        evaluationLayer:
          slotMaef.nQualityConclusiveL4 > 0 && slotMaef.nQualityConclusiveL2 > 0
            ? ('verified_L2_L4' as const)
            : slotMaef.nQualityConclusiveL4 > 0
              ? ('L4_human_adjudicated' as const)
              : slotMaef.nQualityConclusiveL2 > 0
                ? ('L2_deterministic' as const)
                : slotMaef.nQualityConclusiveL3 > 0
                  ? ('L3_semantic_judge' as const)
                  : ('L2_deterministic' as const),
        modelTag: slot.model.tag,
        quantization: q.name,
        cloudProvider: slot.model.cloudProviderId,
        replicates,
        totalAttempts,
        correctCount,
        accuracyScored,
        coverage,
        energyPerCorrectJ: ecpcGrossJ,
        ecpcGrossJ,
        ecpcIncrementalJ,
        ecpcMedianJ: ecpcDist.median,
        ecpcStdDevJ: ecpcDist.stdDev,
        energyPerOutputTokenCorrectResponsesJ,
        meanEnergyPerAttemptJ,
        ci95Accuracy: slotMaef.verifiedAccuracyCI
          ? [slotMaef.verifiedAccuracyCI.low, slotMaef.verifiedAccuracyCI.high]
          : null,
        domain,
        rawStatus: aggRawStatus,
        qualityBadge: aggQualityBadge,
        meanLatencyMs,
        meanTokensPerSec,
        cloudModelledJPerAttempt,
        networkJPerAttempt,
        maefSummary: slotMaef
      };
    });

    const partitions = computePartitionedParetoFrontiers(rawCandidates);
    const frontierMap = new Map<string, { isOnFrontier: boolean; paretoPartitionKey?: string }>();
    for (const part of partitions) {
      for (const p of part.candidates) {
        frontierMap.set(p.id, { isOnFrontier: p.isOnFrontier, paretoPartitionKey: p.paretoPartitionKey });
      }
    }
    const candidates: ComparisonCandidateSummary[] = rawCandidates.map(c => ({
      ...c,
      isOnFrontier: frontierMap.get(c.id)?.isOnFrontier ?? false,
      paretoPartitionKey: frontierMap.get(c.id)?.paretoPartitionKey
    }));

    // Update UI sliders with empirical accuracy measured from the paired run
    setSlots(prev =>
      prev.map(s => {
        const match = candidates.find(c => c.id === s.id);
        return match
          ? {
              ...s,
              estimatedAccuracy: match.accuracyScored ?? s.estimatedAccuracy,
              coverage: match.coverage ?? s.coverage
            }
          : s;
      })
    );

    const experimentId = `cmp_${Date.now().toString(36)}`;
    const report: ComparisonExperimentReport = {
      schemaVersion: 'casualwatt.comparison-report/2.0',
      reportKind: 'comparison',
      experimentId,
      title: `Paired Comparison (${candidates.length} models × ${activeSuite.name})`,
      wallTimeUtc: new Date().toISOString(),
      hardwareName: selectedHardware.name,
      gridRegionName: selectedRegion.name,
      suiteName: activeSuite.name,
      replicates,
      algorithmVersion: ALGORITHM_VERSION,
      baselineProtocolVersion: BASELINE_PROTOCOL_VERSION,
      validatorVersion: VALIDATOR_VERSION,
      groundTruthSource: activeSuite.isStandardized ? `standardized:${activeSuite.id}` : `custom:${activeSuite.id}`,
      energyCalculationMethod: allRuns[0]?.grossEnergy?.method || 'unspecified',
      candidates,
      runs: allRuns
    };

    const saved = await OllamaService.persistResultFile(
      report as unknown as Record<string, unknown>,
      serverConfig.sensorBridgeConnected ? serverConfig.sensorBridgeHost : undefined
    );
    if (saved.fileId) {
      setSavedFileNotice(`Saved ${saved.fileId}.json & .csv`);
    }

    const wasAborted = abortComparisonRef.current;
    addLog(
      wasAborted ? 'warn' : 'success',
      wasAborted
        ? `Confronto interrotto dall'utente (${doneSteps}/${totalSteps} completate)`
        : `COMPLETE Confronto multi-modello (${candidates.length} modelli, ${doneSteps}/${totalSteps}). Frontiera di Pareto aggiornata.`,
      `PASS: ${passedSteps} | FAIL: ${failedSteps}${saved.fileId ? ` | File: ${saved.fileId}.json` : ''}`
    );
    setComparisonProgress({
      done: doneSteps,
      total: totalSteps,
      label: wasAborted
        ? (lang === 'it' ? `Interrotto (${doneSteps}/${totalSteps})` : `Stopped (${doneSteps}/${totalSteps})`)
        : (lang === 'it' ? `Confronto completato (${doneSteps}/${totalSteps})` : `Comparison completed (${doneSteps}/${totalSteps})`),
      passed: passedSteps,
      failed: failedSteps
    });
    setLiveReport(report);
    setProgressText('');
    setIsRunningComparison(false);
  };

  const evaluatedSlots = useMemo(() => {
    return slots.map(slot => {
      const q = resolveQuantForModel(slot.model);
      const liveCand = liveReport?.candidates.find(c => c.id === slot.id);
      const memoryGB = calculateModelMemoryGB(slot.model, q);
      const speeds = estimateTokenSpeed(slot.model, selectedHardware, q, 'quiet_lab');
      const decodePowerWatts = calculatePowerDrawWatts(selectedHardware, 'decode', slot.model, q, 'quiet_lab');

      const secondsPerToken = 1 / Math.max(0.1, liveCand?.meanTokensPerSec || speeds.genTokensPerSec);

      let joulesPerToken: number | null;
      if (liveCand) {
        const slotRuns = liveReport?.runs.filter(r => r.modelTag === liveCand.modelTag && r.executionTarget === liveCand.executionTarget) || [];
        const totalTok = slotRuns.reduce((a, b) => a + (b.totalTokens || 0), 0);
        const totalJ = slotRuns.every(run => typeof run.totalJoules === 'number')
          ? slotRuns.reduce((a, b) => a + (b.totalJoules as number), 0)
          : null;
        joulesPerToken = totalJ !== null && totalTok > 0 ? totalJ / totalTok : null;
      } else if (slot.model.isCloud) {
        // Never use unexecuted heuristic C5 formulas (0.085 * B + 0.12) or * 250 tokens for Cloud models
        joulesPerToken = null;
      } else {
        joulesPerToken = decodePowerWatts * secondsPerToken;
      }

      const whPerToken = joulesPerToken !== null ? joulesPerToken / 3600 : null;
      const tokensPerWh = whPerToken !== null ? Math.round(1 / Math.max(0.000001, whPerToken)) : null;

      const meanEnergyPerAttemptJ: number | null = liveCand
        ? liveCand.meanEnergyPerAttemptJ
        : slot.model.isCloud || joulesPerToken === null
          ? null
          : Number((joulesPerToken * 250).toFixed(1));
      const energyPerCorrectJ: number | null = liveCand
        ? liveCand.energyPerCorrectJ
        : slot.estimatedAccuracy > 0 && meanEnergyPerAttemptJ !== null
          ? Number((meanEnergyPerAttemptJ / slot.estimatedAccuracy).toFixed(1))
          : null;
      const ecpcIncrementalJ = liveCand?.ecpcIncrementalJ ?? null;
      const ecpcGrossAvailableJ = liveCand?.maefSummary?.ecpcGrossAvailableJ ?? null;
      const ecpcIncrementalAvailableJ = liveCand?.maefSummary?.ecpcIncrementalAvailableJ ?? null;
      const ecpcInstabilityWarning = liveCand?.maefSummary?.ecpcInstabilityWarning ?? null;
      const energyPerOutputTokenCorrectResponsesJ: number | null = liveCand
        ? (liveCand.energyPerOutputTokenCorrectResponsesJ ?? liveCand.maefSummary?.energyPerOutputTokenCorrectResponsesAvailableJ ?? null)
        : slot.estimatedAccuracy > 0 && joulesPerToken !== null
          ? Number(joulesPerToken.toFixed(4))
          : null;

      const totalKWh = whPerToken !== null ? Number(((whPerToken * projectedTokens) / 1000).toFixed(3)) : null;
      const totalCost = totalKWh !== null ? Number((totalKWh * selectedRegion.defaultCostPerKWh).toFixed(2)) : null;
      const totalKgCO2 = totalKWh !== null ? Number(((totalKWh * selectedRegion.gCO2PerKWh) / 1000).toFixed(3)) : null;

      // Never fabricate a Wilson CI or synthetic [0, 0] before a real paired run executes
      const ci95: [number, number] | null = liveCand?.ci95Accuracy ?? null;

      return {
        ...slot,
        memoryGB,
        speeds: liveCand ? { ...speeds, genTokensPerSec: liveCand.meanTokensPerSec } : speeds,
        joulesPerToken: joulesPerToken !== null ? Number(joulesPerToken.toFixed(3)) : null,
        tokensPerWh,
        meanEnergyPerAttemptJ,
        energyPerCorrectJ,
        ecpcIncrementalJ,
        ecpcGrossAvailableJ,
        ecpcIncrementalAvailableJ,
        ecpcInstabilityWarning,
        energyPerOutputTokenCorrectResponsesJ,
        cloudModelledJPerAttempt: liveCand ? liveCand.cloudModelledJPerAttempt : null,
        ci95,
        totalKWh,
        totalCost,
        totalKgCO2,
        liveCandidate: liveCand
      };
    });
  }, [slots, selectedHardware, selectedRegion, projectedTokens, liveReport]);

  const paretoPartitions = useMemo(() => {
    return computePartitionedParetoFrontiers(
      evaluatedSlots.map(s => ({
        id: s.id,
        label: s.model.isCloud ? s.model.name : `${s.model.name} (${resolveQuantForModel(s.model).id})`,
        executionTarget: s.model.isCloud ? 'cloud_model' : 'local_ollama',
        datasetId: activeSuite?.id || 'preview',
        datasetRevision: activeSuite?.version || '1.0.0',
        split: 'suite',
        scorerId: 'deterministic-schema-suite',
        scorerVersion: VALIDATOR_VERSION,
        energyMethod: s.liveCandidate?.energyMethod || (s.model.isCloud ? 'unavailable_cloud' : 'bandwidth-tdp-physics-model'),
        accuracyScored: s.liveCandidate ? s.liveCandidate.accuracyScored : s.estimatedAccuracy,
        coverage: s.liveCandidate ? s.liveCandidate.coverage : s.coverage,
        energyPerCorrectJ: s.energyPerCorrectJ,
        ecpcGrossJ: s.energyPerCorrectJ,
        ecpcIncrementalJ: s.ecpcIncrementalJ,
        energyPerOutputTokenCorrectResponsesJ: s.energyPerOutputTokenCorrectResponsesJ,
        meanEnergyPerAttemptJ: s.meanEnergyPerAttemptJ,
        ci95Accuracy: s.ci95,
        domain: s.liveCandidate?.domain || (s.model.isCloud ? 'cloud_server' : 'simulated_physics')
      }))
    );
  }, [evaluatedSlots, activeSuite]);

  const paretoCandidates = useMemo(
    () => paretoPartitions.flatMap(p => p.candidates),
    [paretoPartitions]
  );

  const finiteJpt = evaluatedSlots.map(s => s.joulesPerToken).filter((v): v is number => v !== null);
  const minJoules = finiteJpt.length > 0 ? Math.min(...finiteJpt) : 0;
  const maxJoules = finiteJpt.length > 0 ? Math.max(...finiteJpt) : 0;

  return (
    <div className="space-y-6">
      {/* Header & Live Paired Runner Controls */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-black text-white flex items-center gap-2">
              <Sliders className="w-5 h-5 text-emerald-400" />
              {t.comparator.heading}
            </h2>
            <p className="text-xs text-slate-400 mt-1 max-w-2xl">
              {t.comparator.description}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={handleAddModel}
              disabled={slots.length >= 4 || isRunningComparison}
              title={lang === 'it' ? 'Aggiungi uno slot modello al confronto affiancato (max 4 modelli)' : 'Add another model slot to side-by-side comparison (max 4 models)'}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 text-xs font-bold border border-slate-700 transition-all"
            >
              <Plus className="w-4 h-4 text-emerald-400" />
              {t.comparator.addModel} ({slots.length}/4)
            </button>

            <button
              onClick={handleRunLiveComparison}
              disabled={isRunningComparison || slots.length < 1 || !activeSuite}
              title={
                lang === 'it'
                  ? 'Esegue la stessa suite su tutti gli slot con ordine repliche bilanciato per calcolare ECPC e frontiera di Pareto reale'
                  : 'Run the selected suite across all model slots to measure empirical accuracy, ECPC, and real Pareto frontier'
              }
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold shadow-lg transition-all ${
                isRunningComparison
                  ? 'bg-amber-500 text-slate-950 animate-pulse'
                  : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-emerald-500/20'
              }`}
            >
              {isRunningComparison ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4 fill-slate-950" />}
              {isRunningComparison
                ? (lang === 'it' ? 'Confronto in corso...' : 'Running Paired Benchmark...')
                : (lang === 'it' ? 'Esegui Confronto Reale' : 'Run Paired Comparison')}
            </button>

            {isRunningComparison && (
              <button
                type="button"
                onClick={() => {
                  abortComparisonRef.current = true;
                  addLog('warn', lang === 'it' ? 'Arresto richiesto: termine dopo il task corrente...' : 'Stop requested: halting after current task...');
                }}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-500 hover:bg-rose-400 text-white text-xs font-bold shadow-lg transition-all"
              >
                <Square className="w-3.5 h-3.5 fill-white" />
                {lang === 'it' ? 'Ferma' : 'Stop'}
              </button>
            )}
          </div>
        </div>

        {/* Paired Runner Suite + Replicates Bar */}
        <div className="pt-4 border-t border-slate-800/80 grid grid-cols-1 sm:grid-cols-12 gap-3 text-xs items-end">
          <div className="sm:col-span-6">
            <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
              {lang === 'it' ? 'Schema di Test per Confronto Accoppiato' : 'Shared Test Schema Suite'}
            </label>
            <select
              value={activeSuite?.id || ''}
              disabled={isRunningComparison}
              onChange={(e) => setSelectedSuiteId(e.target.value)}
              title={lang === 'it' ? 'Suite condivisa identica su cui tutti i modelli vengono valutati' : 'Shared identical test suite evaluated across all candidate models'}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white font-semibold"
            >
              {testSuites.map(s => (
                <option key={s.id} value={s.id}>{s.name} ({s.tasks.length} tasks)</option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-3">
            <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
              Replicates (Paired Runs)
            </label>
            <select
              value={replicates}
              disabled={isRunningComparison}
              onChange={(e) => setReplicates(Number(e.target.value))}
              title={lang === 'it' ? 'Numero di ripetizioni per ciascun task per ridurre la varianza statistica' : 'Number of repetitions per task to reduce variance'}
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white font-semibold"
            >
              <option value={1}>1 replicate</option>
              <option value={2}>2 replicates</option>
              <option value={3}>3 replicates</option>
            </select>
          </div>

          <div className="sm:col-span-3 flex items-center justify-end gap-2">
            {savedFileNotice && (
              <button
                type="button"
                onClick={onOpenResultsViewer}
                title={lang === 'it' ? 'Apri il report completo del confronto nell’Archivio Report' : 'Open the comparison report in Results Viewer'}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-bold text-xs"
              >
                <FileBarChart2 className="w-3.5 h-3.5" />
                {lang === 'it' ? 'Apri Report' : 'Open Report'}
              </button>
            )}
          </div>
        </div>

        {progressText && (
          <div className="bg-amber-950/40 border border-amber-500/30 rounded-xl p-3 text-xs font-mono text-amber-200 flex items-center gap-2">
            <RefreshCw className="w-3.5 h-3.5 animate-spin text-amber-400 shrink-0" />
            <span>{progressText}</span>
          </div>
        )}

        {savedFileNotice && (
          <div className="bg-emerald-950/40 border border-emerald-500/30 rounded-xl p-3 text-xs font-mono text-emerald-300 flex items-center justify-between">
            <span className="flex items-center gap-2">
              <Save className="w-3.5 h-3.5" /> {savedFileNotice}
            </span>
            <button onClick={onOpenResultsViewer} className="underline text-white">
              {lang === 'it' ? 'Vai a Report Risultati →' : 'Go to Results Viewer →'}
            </button>
          </div>
        )}

        <div className="pt-4 border-t border-slate-800/80">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-2">
            <label className="text-xs font-bold uppercase tracking-wider text-slate-300 tabular-nums">
              {t.comparator.projectedTokens}: <span className="text-emerald-400 font-mono text-sm">{projectedTokens.toLocaleString()} tokens</span>
            </label>
            <div className="flex items-center gap-1 text-[11px] font-mono">
              {[100_000, 1_000_000, 10_000_000, 50_000_000].map(val => (
                <button
                  key={val}
                  onClick={() => setProjectedTokens(val)}
                  title={lang === 'it' ? `Proietta energia, costo e CO2 su ${(val).toLocaleString()} token generati` : `Project energy, cost, and CO2 across ${val.toLocaleString()} generated tokens`}
                  className={`px-2 py-0.5 rounded ${
                    projectedTokens === val ? 'bg-emerald-500 text-slate-950 font-bold' : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  {val >= 1_000_000 ? `${val / 1_000_000}M` : `${val / 1000}k`}
                </button>
              ))}
            </div>
          </div>
          <input
            type="range"
            min={100_000}
            max={50_000_000}
            step={100_000}
            value={projectedTokens}
            onChange={(e) => setProjectedTokens(Number(e.target.value))}
            title={lang === 'it' ? 'Regola il volume di token proiettati per scalare costi e impatto ambientale' : 'Adjust projected token volume to scale energy cost and environmental footprint'}
            className="w-full accent-emerald-500 cursor-pointer"
          />
        </div>
      </div>

      <div className="mb-4">
        <ExecutionModeAdvisory
          lang={lang}
          context="comparator"
          baselineProtocol="baseline_v2"
          networkInfo={serverConfig.networkInfo}
          bridgeConnected={serverConfig.sensorBridgeConnected}
          headlessCommand="npm run benchmark:headless -- --no-ui --mode suite --spec path/to/suite_spec.json --baseline-protocol baseline-v2"
        />
      </div>

      <div className="mb-6">
        <ExecutionTerminal
          title="casualwatt-metrology ~ pareto multi-model comparison execution stream"
          logs={terminalLogs}
          isRunning={isRunningComparison}
          progress={comparisonProgress}
          onClear={() => {
            setTerminalLogs([]);
            if (!isRunningComparison) setComparisonProgress(null);
          }}
          maxHeight="max-h-60"
        />
      </div>

      {/* Side-by-Side Model Cards (Local + Cloud mixable) */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {evaluatedSlots.map((slot) => {
          const pareto = paretoCandidates.find(p => p.id === slot.id);
          const isOnFrontier = pareto?.isOnFrontier;

          return (
            <div
              key={slot.id}
              className={`bg-slate-900/90 border rounded-2xl p-5 shadow-xl transition-all relative flex flex-col justify-between ${
                isOnFrontier ? 'border-emerald-500/60 shadow-emerald-500/10' : 'border-slate-800'
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-2 mb-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-1 mb-1.5">
                      {isOnFrontier && (
                        <span
                          title={lang === 'it' ? 'Modello non dominato all’interno della propria partizione (massima accuratezza a parità di energia o minor energia a parità di accuratezza)' : 'Non-dominated model within its own domain partition (highest accuracy per Joule or lowest energy per accuracy)'}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 text-[10px] font-bold uppercase"
                        >
                          <Award className="w-3 h-3" /> Pareto Frontier
                        </span>
                      )}
                      <span
                        title={
                          slot.model.isCloud
                            ? lang === 'it'
                              ? 'Dominio Cloud C5 (cloud_server): confrontato solo contro altri modelli cloud nella stessa partizione'
                              : 'Cloud C5 domain (cloud_server): compared strictly within the cloud partition'
                            : lang === 'it'
                              ? 'Dominio Locale: misurato su host fisico (EMI/RAPL/NVML)'
                              : 'Local host domain: measured physically via EMI/RAPL/NVML'
                        }
                        className={`px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                        slot.model.isCloud
                          ? 'bg-purple-500/15 text-purple-300 border-purple-500/30'
                          : 'bg-slate-800 text-slate-300 border-slate-700'
                      }`}>
                        {slot.model.isCloud ? 'CLOUD C5' : 'LOCAL'}
                      </span>
                    </div>
                    <h3 className="font-bold text-white text-sm">{slot.model.name}</h3>
                  </div>

                  {slots.length > 1 && !isRunningComparison && (
                    <button
                      onClick={() => handleRemoveSlot(slot.id)}
                      className="p-1 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-slate-800 transition-colors"
                      title={lang === 'it' ? 'Rimuovi questo modello dal confronto' : 'Remove model from comparison'}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>

                <div className="space-y-2 mb-4">
                  <select
                    value={slot.model.id}
                    disabled={isRunningComparison}
                    onChange={(e) => {
                      const found = allModelsPool.find(m => m.id === e.target.value);
                      if (found) {
                        handleUpdateSlot(slot.id, { model: found, estimatedAccuracy: 0.5 });
                      }
                    }}
                    aria-label={t.bench.modelLabel}
                    title={lang === 'it' ? 'Seleziona modello locale Ollama, Cloud live o simulazione EcoLogits per questo slot' : 'Select local Ollama, Cloud live, or EcoLogits simulation model for this slot'}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-slate-200 font-semibold focus:outline-none focus:border-emerald-500"
                  >
                    {installedModels.length > 0 ? (
                      <optgroup label={lang === 'it' ? 'Ollama Locale (Installati sul PC)' : 'Local Ollama (Installed on PC)'}>
                        {installedModels.map(m => (
                          <option key={m.id} value={m.id}>[LIVE] {m.name} ({m.parameterLabel})</option>
                        ))}
                      </optgroup>
                    ) : (
                      <option value="local:none" disabled>
                        {lang === 'it' ? 'Nessun modello Ollama rilevato sul PC' : 'No local Ollama models detected'}
                      </option>
                    )}
                    <optgroup label={lang === 'it' ? 'Cloud API Live (Catalogo EcoLogits / Proxy)' : 'Cloud Live APIs (EcoLogits / Proxy)'}>
                      {CLOUD_MODELS.filter(m => m.cloudCapability !== 'video_impacts').map(m => (
                        <option key={m.id} value={m.id}>{m.name}</option>
                      ))}
                    </optgroup>
                    <optgroup label={lang === 'it' ? 'Simulazione EcoLogits (models.json)' : 'EcoLogits Simulation (models.json)'}>
                      {ECOLOGITS_SIMULATION_MODELS.filter(m => m.cloudCapability !== 'video_impacts').map(m => (
                        <option key={m.id} value={m.id}>[SIM] {m.name.replace(' [Simulazione EcoLogits]', '').replace(' [Simulazione EcoLogits / Roofline]', '')}</option>
                      ))}
                    </optgroup>
                    <optgroup label="EcoLogits Video Impacts (C5)">
                      {ECOLOGITS_SIMULATION_MODELS.filter(m => m.cloudCapability === 'video_impacts').map(m => (
                        <option key={m.id} value={m.id}>[VIDEO C5] {m.name}</option>
                      ))}
                    </optgroup>
                  </select>

                  <div
                    className="bg-slate-950/60 p-2 rounded-xl border border-slate-800/80 text-[11px] tabular-nums"
                    title={
                      slot.liveCandidate
                        ? lang === 'it'
                          ? 'Accuratezza empirica misurata sul test eseguito'
                          : 'Empirical accuracy measured from the executed test'
                        : lang === 'it'
                          ? 'Accuratezza ipotetica di riferimento per esplorare la frontiera di Pareto prima dell’esecuzione'
                          : 'Reference accuracy slider for Pareto what-if exploration before running live'
                    }
                  >
                    <div className="flex justify-between text-slate-400 mb-1">
                      <span>{slot.liveCandidate ? 'Empirical Accuracy:' : 'Task Accuracy (Ref):'}</span>
                      <span className="font-mono font-bold text-white">
                        {slot.liveCandidate && slot.liveCandidate.accuracyScored === null
                          ? (lang === 'it' ? 'Non valutabile' : 'Unscored')
                          : `${(slot.estimatedAccuracy * 100).toFixed(0)}%`}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      disabled={isRunningComparison || Boolean(slot.liveCandidate)}
                      value={Math.round(slot.estimatedAccuracy * 100)}
                      onChange={(e) => handleUpdateSlot(slot.id, { estimatedAccuracy: Number(e.target.value) / 100 })}
                      className="w-full accent-teal-400 cursor-pointer h-1 disabled:opacity-50"
                    />
                    <div className="flex justify-between text-[10px] text-slate-400 mt-1.5 font-mono">
                      <span>{lang === 'it' ? 'IC 95%:' : '95% CI:'}</span>
                      <span className={slot.ci95 ? 'text-slate-200' : 'text-slate-500'}>
                        {slot.ci95
                          ? `[${(slot.ci95[0] * 100).toFixed(1)}% – ${(slot.ci95[1] * 100).toFixed(1)}%]`
                          : (lang === 'it' ? 'Non disponibile' : 'Unavailable')}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="space-y-2 border-t border-slate-800/80 pt-3 text-xs tabular-nums">
                  <div className="flex justify-between items-center">
                    <span className="text-slate-400 flex items-center gap-1.5">
                      <HardDrive className="w-3.5 h-3.5 text-teal-400" />
                      {slot.model.isCloud ? 'Domain:' : 'VRAM:'}
                    </span>
                    <span className="font-mono font-bold text-white">
                      {slot.model.isCloud ? 'cloud_server' : `${slot.memoryGB} GB`}
                    </span>
                  </div>

                  <div className="flex justify-between items-center">
                    <span className="text-slate-400 flex items-center gap-1.5">
                      <Gauge className="w-3.5 h-3.5 text-teal-400" />
                      Velocity:
                    </span>
                    <span className="font-mono font-bold text-teal-400">{slot.speeds.genTokensPerSec} tok/s</span>
                  </div>

                  {(() => {
                    const shownGross = slot.energyPerCorrectJ ?? slot.ecpcGrossAvailableJ;
                    const shownInc = slot.ecpcIncrementalJ ?? slot.ecpcIncrementalAvailableJ;
                    const isUnstableEcpc =
                      Boolean(slot.ecpcInstabilityWarning) ||
                      (shownGross !== null && slot.energyPerCorrectJ === null) ||
                      (shownInc !== null && slot.ecpcIncrementalJ === null);
                    return (
                      <div
                        className="flex justify-between items-center gap-2"
                        title={
                          slot.ecpcInstabilityWarning ??
                          (lang === 'it'
                            ? 'Energy Cost Per Correct Response (lorda e incrementale E_inc)'
                            : 'Energy Cost Per Correct Response (Gross and net incremental E_inc)')
                        }
                      >
                        <span className="text-slate-400 flex items-center gap-1.5">
                          <Zap className="w-3.5 h-3.5 text-amber-400" />
                          ECPC (Gross / Inc):
                        </span>
                        <span className={`font-mono font-bold text-right ${isUnstableEcpc ? 'text-amber-300' : 'text-emerald-400'}`}>
                          {shownGross !== null ? `${shownGross} J` : 'UNDEFINED'}
                          {shownInc !== null ? ` / ${shownInc} J` : ''}
                          {isUnstableEcpc && (shownGross !== null || shownInc !== null) && (
                            <span className="ml-1.5 px-1 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[9px] font-bold">
                              ⚠ {lang === 'it' ? 'INSTABILE' : 'UNSTABLE'}
                            </span>
                          )}
                        </span>
                      </div>
                    );
                  })()}

                  <div
                    className="flex justify-between items-center"
                    title={lang === 'it' ? 'Joule medi per token di output calcolati sulle sole risposte corrette' : 'Average Joules per output token over verified correct responses only'}
                  >
                    <span className="text-slate-400 flex items-center gap-1.5">
                      <Zap className="w-3.5 h-3.5 text-teal-400" />
                      J/tok (Correct Resp.):
                    </span>
                    <span className="font-mono font-bold text-teal-300">
                      {slot.energyPerOutputTokenCorrectResponsesJ !== null ? `${slot.energyPerOutputTokenCorrectResponsesJ} J/tok` : 'UNDEFINED'}
                    </span>
                  </div>

                  <div
                    className="flex justify-between items-center"
                    title={lang === 'it' ? 'Stima modellata datacenter C5 per singolo tentativo (EcoLogits o Roofline)' : 'Modelled datacenter C5 energy estimate per attempt (EcoLogits or Roofline)'}
                  >
                    <span className="text-slate-400 flex items-center gap-1.5">
                      <Cloud className="w-3.5 h-3.5 text-purple-400" />
                      Cloud Modelled:
                    </span>
                    <span className="font-mono font-bold text-purple-300">
                      {slot.cloudModelledJPerAttempt !== null ? `${slot.cloudModelledJPerAttempt} J` : 'UNAVAILABLE'}
                    </span>
                  </div>
                </div>
              </div>

              <div className="mt-4 pt-3 border-t border-slate-800 bg-slate-950/70 -mx-5 -mb-5 p-4 rounded-b-2xl tabular-nums">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-2">
                  Impact ({projectedTokens.toLocaleString()} tok):
                </span>
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                    <span className="text-[10px] text-slate-400 block">Energy</span>
                    <span className="text-xs font-bold font-mono text-emerald-400">
                      {slot.totalKWh !== null ? `${slot.totalKWh} kWh` : 'N/A'}
                    </span>
                  </div>
                  <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                    <span className="text-[10px] text-slate-400 block">Cost</span>
                    <span className="text-xs font-bold font-mono text-purple-400">
                      {slot.totalCost !== null ? `${selectedRegion.currencySymbol}${slot.totalCost}` : 'N/A'}
                    </span>
                  </div>
                  <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                    <span className="text-[10px] text-slate-400 block">Carbon</span>
                    <span className="text-xs font-bold font-mono text-amber-400">
                      {slot.totalKgCO2 !== null ? `${slot.totalKgCO2} kg` : 'N/A'}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Pareto Frontier Visualization (Strictly Homogeneous Partitions) */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-200 flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-emerald-400" />
            {lang === 'it'
              ? 'Frontiere di Pareto Omogenee: Accuracy vs ECPC (Partizioni Separate)'
              : 'Homogeneous Pareto Frontiers: Accuracy Scored vs ECPC (Separate Partitions)'}
          </h3>
          <span className="text-[11px] font-mono text-slate-400">
            Top-Left = High Accuracy, Low Joules/Correct (never mixes local vs cloud domains)
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {paretoPartitions.map((part) => {
            const partMaxEcpc = Math.max(100, ...part.candidates.map(c => c.energyPerCorrectJ ?? 0));
            const frontierPts = part.candidates
              .filter(c => c.isOnFrontier && c.energyPerCorrectJ !== null && c.accuracyScored !== null)
              .sort((a, b) => (a.energyPerCorrectJ ?? 0) - (b.energyPerCorrectJ ?? 0))
              .map(c => {
                const x = 50 + ((c.energyPerCorrectJ ?? 0) / partMaxEcpc) * 310;
                const y = 145 - (c.accuracyScored ?? 0) * 120;
                return `${x},${y}`;
              });

            return (
              <div key={part.partitionKey} className="bg-slate-950 border border-slate-800 rounded-xl p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
                  <span className="text-emerald-300 font-bold">
                    {part.executionTarget} • {part.domain}
                  </span>
                  <span className="text-slate-400">{part.energyMethod}</span>
                </div>
                <svg viewBox="0 0 400 180" className="w-full h-52 overflow-visible">
                  <line x1="40" y1="150" x2="380" y2="150" stroke="#334155" strokeWidth="1" />
                  <line x1="40" y1="15" x2="40" y2="150" stroke="#334155" strokeWidth="1" />
                  <text x="210" y="172" fill="#94a3b8" fontSize="9" textAnchor="middle">
                    ECPC — Energy per Correct Answer (Joules, lower is better) →
                  </text>
                  <text x="12" y="85" fill="#94a3b8" fontSize="9" textAnchor="middle" transform="rotate(-90 12 85)">
                    Accuracy (%) ↑
                  </text>

                  <line x1="40" y1="50" x2="380" y2="50" stroke="#1e293b" strokeDasharray="3,3" strokeWidth="0.7" />
                  <line x1="40" y1="100" x2="380" y2="100" stroke="#1e293b" strokeDasharray="3,3" strokeWidth="0.7" />

                  {frontierPts.length > 1 && (
                    <polyline
                      points={frontierPts.join(' ')}
                      fill="none"
                      stroke="#10b981"
                      strokeWidth="1.5"
                      strokeDasharray="4,3"
                    />
                  )}

                  {part.candidates.map((c) => {
                    if (c.energyPerCorrectJ === null || c.accuracyScored === null) return null;
                    const x = 50 + (c.energyPerCorrectJ / partMaxEcpc) * 310;
                    const y = 145 - c.accuracyScored * 120;
                    const ciBounds = Array.isArray(c.ci95Accuracy) && c.ci95Accuracy.length === 2
                      ? c.ci95Accuracy
                      : null;
                    const ciLabel = ciBounds
                      ? `[${(ciBounds[0] * 100).toFixed(1)}% – ${(ciBounds[1] * 100).toFixed(1)}%]`
                      : (lang === 'it' ? 'Non disponibile' : 'Unavailable');
                    const yCiLow = ciBounds ? 145 - ciBounds[0] * 120 : null;
                    const yCiHigh = ciBounds ? 145 - ciBounds[1] * 120 : null;
                    return (
                      <g key={c.id}>
                        <title>
                          {`${c.label} • Acc: ${(c.accuracyScored * 100).toFixed(1)}% • IC 95%: ${ciLabel} • ECPC: ${c.energyPerCorrectJ} J`}
                        </title>
                        {yCiLow !== null && yCiHigh !== null && (
                          <line
                            x1={x}
                            y1={yCiHigh}
                            x2={x}
                            y2={yCiLow}
                            stroke={c.isOnFrontier ? '#34d399' : '#94a3b8'}
                            strokeWidth="1.2"
                            strokeOpacity="0.6"
                          />
                        )}
                        <circle
                          cx={x}
                          cy={y}
                          r={c.isOnFrontier ? 6 : 4.5}
                          fill={c.isOnFrontier ? '#10b981' : '#64748b'}
                          stroke={c.isOnFrontier ? '#a7f3d0' : '#94a3b8'}
                          strokeWidth="1.5"
                        />
                        <text x={x + 8} y={y + 3} fill={c.isOnFrontier ? '#34d399' : '#cbd5e1'} fontSize="8.5" fontWeight="bold">
                          {c.label} ({(c.accuracyScored * 100).toFixed(0)}%, {c.energyPerCorrectJ}J)
                        </text>
                      </g>
                    );
                  })}
                </svg>
                {part.candidates.every(c => c.energyPerCorrectJ === null) && (
                  <p className="text-[11px] font-mono text-amber-300/90">
                    {lang === 'it'
                      ? 'Nessun punto plottabile finché ECPC/energia di questa partizione è UNAVAILABLE.'
                      : 'No plottable points while energy/ECPC for this partition is UNAVAILABLE.'}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Relative Efficiency Bar Chart */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl">
        <h3 className="text-sm font-bold text-slate-200 mb-4 flex items-center gap-2">
          <BarChart3 className="w-4 h-4 text-emerald-400" />
          {lang === 'it' ? 'Confronto Diretto: Joule per Token Emesso' : 'Direct Comparison: Joules per Emitted Token'}
        </h3>

        <div className="space-y-3 tabular-nums">
          {evaluatedSlots.map((slot) => {
            const pct = slot.joulesPerToken !== null && maxJoules > 0 ? (slot.joulesPerToken / maxJoules) * 100 : 0;
            return (
              <div key={slot.id} className="space-y-1">
                <div className="flex justify-between text-xs font-semibold">
                  <span className="text-slate-300">
                    {slot.model.name} <span className="text-slate-500">({slot.model.isCloud ? 'cloud_server' : resolveQuantForModel(slot.model).name})</span>
                  </span>
                  <span className="font-mono text-slate-200">
                    {slot.joulesPerToken !== null && slot.totalKWh !== null
                      ? `${slot.joulesPerToken} J/token (${slot.totalKWh} kWh / ${(projectedTokens / 1_000_000).toFixed(1)}M)`
                      : 'UNAVAILABLE'}
                  </span>
                </div>
                <div className="w-full bg-slate-950 rounded-full h-3 overflow-hidden p-0.5 border border-slate-800">
                  {slot.joulesPerToken !== null ? (
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${
                        slot.joulesPerToken === minJoules
                          ? 'bg-emerald-500'
                          : pct < 50
                            ? 'bg-teal-400'
                            : pct < 80
                              ? 'bg-amber-400'
                              : 'bg-rose-500'
                      }`}
                      style={{ width: `${Math.max(6, pct)}%` }}
                    />
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
