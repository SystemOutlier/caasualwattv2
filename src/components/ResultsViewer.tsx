import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  FileBarChart2,
  RefreshCw,
  Upload,
  Download,
  FileCode,
  Award,
  Activity,
  ShieldCheck,
  Cloud,
  Sparkles,
  ZoomIn,
  X
} from 'lucide-react';
import {
  Language,
  OllamaServerConfig,
  SavedResultSummary,
  BenchmarkResult,
  EnergyDomain,
  ExecutionTarget,
  MaefParetoEvaluationLayer
} from '../types';
import { OllamaService } from '../services/ollamaService';
import { GoogleDriveExporter, DriveExportArtifact } from './GoogleDriveExporter';
import { PhaseBreakdownPanel } from './PhaseBreakdownPanel';
import { SensorCalibrationNotice } from './SensorCalibrationNotice';
import { MudilabParetoChart } from './MudilabChartsAndDocs';
import type { MudilabStrategyAggregate } from '../types/mudilab';
import {
  buildStandaloneHtmlReport,
  exportCanonicalRunsToCsv,
  filterUiQualityReasons,
  getQualityDisplayDescriptor,
  mapRawStatusToUiBadge,
  normalizeRawQualityStatus,
  normalizeBridgePhaseBreakdown,
  resolveEffectiveRunQualityStatus,
  computeEcpcMetrics,
  computePartitionedParetoFrontiers,
  ParetoPartitionGroup
} from '../utils/energyCalculator';

interface ResultsViewerProps {
  lang: Language;
  serverConfig: OllamaServerConfig;
}

export const ResultsViewer: React.FC<ResultsViewerProps> = ({ lang, serverConfig }) => {
  const [files, setFiles] = useState<SavedResultSummary[]>([]);
  const [isLoadingList, setIsLoadingList] = useState(false);
  const [selectedSummary, setSelectedSummary] = useState<SavedResultSummary | null>(null);
  const [loadedPayload, setLoadedPayload] = useState<Record<string, any> | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [paretoEnergyAxis, setParetoEnergyAxis] = useState<'ecpc' | 'mean'>('ecpc');
  const [selectedPartitionKey, setSelectedPartitionKey] = useState<string>('');
  const [isParetoModalOpen, setIsParetoModalOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refreshFiles = async () => {
    setIsLoadingList(true);
    const list = await OllamaService.listSavedResults(
      serverConfig.sensorBridgeConnected ? serverConfig.sensorBridgeHost : undefined
    );
    setFiles(list);
    setIsLoadingList(false);
    if (!loadedPayload && list.length > 0) {
      await handleSelectFile(list[0]);
    }
  };

  useEffect(() => {
    refreshFiles();
  }, [serverConfig.sensorBridgeConnected]);

  const handleSelectFile = async (item: SavedResultSummary) => {
    setSelectedSummary(item);
    setUploadError(null);
    const content = await OllamaService.loadSavedResult(
      item.fileId,
      item.source,
      serverConfig.sensorBridgeConnected ? serverConfig.sensorBridgeHost : undefined
    );
    if (content) {
      setLoadedPayload(content);
      setSelectedPartitionKey('');
      setIsParetoModalOpen(false);
    }
  };

  const handleLocalFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadError(null);
    try {
      const text = await file.text();
      if (file.name.endsWith('.jsonl')) {
        const lines = text.split('\n').map(l => l.trim()).filter(Boolean).map(l => JSON.parse(l));
        const headers = lines.filter((r: any) => r.record_type === 'run_header' || !r.record_type);
        setLoadedPayload({
          reportKind: 'batch',
          title: `Uploaded JSONL: ${file.name}`,
          savedAtUtc: new Date().toISOString(),
          runs: headers
        });
        setSelectedSummary(null);
        setSelectedPartitionKey('');
        setIsParetoModalOpen(false);
      } else if (file.name.endsWith('.json')) {
        const parsed = JSON.parse(text);
        setLoadedPayload({ title: file.name, ...parsed });
        setSelectedSummary(null);
        setSelectedPartitionKey('');
        setIsParetoModalOpen(false);
      } else {
        setUploadError('Please upload a .json or .jsonl CasualWatt result file.');
      }
    } catch {
      setUploadError('Could not parse uploaded file as valid JSON/JSONL.');
    } finally {
      e.target.value = '';
    }
  };

  const rawRuns = loadedPayload
    ? Array.isArray(loadedPayload.runs)
      ? loadedPayload.runs
      : loadedPayload.modelName || loadedPayload.runId
        ? [loadedPayload]
        : []
    : [];

  const runs: BenchmarkResult[] = rawRuns.map((r: any) => {
    const gross = r.gross_energy_j ?? r.totalJoules ?? r.grossEnergy?.joules ?? r.energy?.grossJ ?? null;
    const inc = r.net_or_modelled_energy_j ?? r.incrementalJoules ?? r.energy?.incrementalJ ?? null;
    const compTok = r.completion_tokens ?? r.completionTokens ?? r.totalCompletionTokens ?? r.tokens ?? 0;
    const promptTok = r.prompt_tokens ?? r.promptTokens ?? r.totalPromptTokens ?? 0;
    const totTok = r.total_tokens ?? r.totalTokens ?? (compTok + promptTok);
    const respText = r.response_text ?? r.responseSnippet ?? r.response ?? r.finalAnswer ?? '';
    const promptTxt = r.promptText ?? r.prompt_id ?? r.prompt ?? r.query ?? '';
    const energyRawStat =
      typeof r.energy?.rawStatus === 'string' && r.energy.rawStatus.trim()
        ? normalizeRawQualityStatus(r.energy.rawStatus)
        : null;
    const mudilabQuality =
      energyRawStat ??
      (r.energy?.qualityBadge === 'VALID'
        ? 'VALID'
        : r.energy?.qualityBadge === 'UNCERTAIN'
          ? 'QUALIFIED'
          : r.energy?.qualityBadge === 'UNAVAILABLE'
            ? 'UNAVAILABLE'
            : null);
    const rawStat = mudilabQuality ?? resolveEffectiveRunQualityStatus(r);
    const noteReasons =
      typeof r.energy_notes === 'string' && r.energy_notes.trim().length > 0
        ? r.energy_notes
            .split(';')
            .map((s: string) => s.trim())
            .filter(Boolean)
        : [];
    const rawReasons = Array.isArray(r.qualityMetrics?.reasons)
      ? r.qualityMetrics.reasons
      : Array.isArray(r.energy?.reasons)
        ? r.energy.reasons
        : noteReasons;
    const filteredQualityReasons = filterUiQualityReasons(rawReasons);
    const model =
      r.model_name ??
      r.modelName ??
      r.modelTag ??
      (r.model ? `${r.model}${r.strategyId ? ` · ${r.strategyId}` : ''}` : 'unknown-model');
    const lat = r.latency_s ?? (((r.latencyMs ?? r.totalLatencyMs ?? 0)) / 1000);
    const tps = lat > 0 ? totTok / lat : 0;
    const energyDomain = r.energy_domain ?? r.energy?.domain ?? 'cpu_package';
    const energyMethod =
      r.energy?.method ??
      r.energy_method ??
      (energyDomain.includes('physics') ? 'physics-model' : energyDomain === 'cloud_server' ? 'cloud_physics_c5' : 'emi-counter');

    const mudilabEvaluation =
      r.verdict && typeof r.verdict.overallCorrect === 'boolean'
        ? {
            isCorrect: Boolean(r.verdict.overallCorrect),
            correctnessVerdict: (r.verdict.overallCorrect ? 'correct' : 'incorrect') as 'correct' | 'incorrect',
            complianceStatus: 'pass' as const,
            note: [
              r.taskId ? `[${r.taskId}]` : null,
              r.verdict.failureCategory && r.verdict.failureCategory !== 'none' ? r.verdict.failureCategory : null,
              r.verdict.expectedSummary ? `expected ${r.verdict.expectedSummary}` : null
            ]
              .filter(Boolean)
              .join(' · ')
          }
        : null;

    const driftVal =
      typeof r.baseline_drift_pct === 'number'
        ? r.baseline_drift_pct
        : typeof r.energy?.driftPercent === 'number'
          ? r.energy.driftPercent
          : null;
    const cvVal =
      typeof r.baseline_pre_cv_pct === 'number'
        ? r.baseline_pre_cv_pct
        : typeof r.energy?.preCvPercent === 'number'
          ? r.energy.preCvPercent
          : null;
    const snrVal = typeof r.energy?.snr === 'number' ? r.energy.snr : null;

    return {
      ...r,
      id: r.id || r.runId || `run_${Math.random().toString(36).substring(2, 9)}`,
      modelName: model,
      modelTag: model,
      sourceMode: r.sourceMode || r.target_type || r.executionTarget || 'local_ollama',
      totalJoules: gross,
      grossEnergy:
        r.grossEnergy ||
        (gross !== null
          ? {
              joules: gross,
              basis: 'gross_cpu_package',
              method: energyMethod,
              domain: energyDomain
            }
          : undefined),
      incrementalJoules: inc,
      completionTokens: compTok,
      promptTokens: promptTok,
      totalTokens: totTok,
      tokensPerSecond: Number(tps.toFixed(2)),
      joulesPerTotalToken: totTok > 0 && gross !== null ? gross / totTok : undefined,
      joulesPerOutputToken: compTok > 0 && gross !== null ? gross / compTok : undefined,
      promptText: promptTxt,
      responseSnippet: respText,
      thinkingText: r.thinking_text ?? r.thinkingText,
      phaseBreakdown: r.phaseBreakdown ?? normalizeBridgePhaseBreakdown(r.phase_breakdown),
      rawStatus: rawStat,
      qualityStatus: rawStat,
      qualityBadge: mapRawStatusToUiBadge(rawStat),
      qualityMetrics: r.qualityMetrics
        ? {
            ...r.qualityMetrics,
            reasons: filteredQualityReasons
          }
        : filteredQualityReasons.length > 0 || driftVal !== null || cvVal !== null || snrVal !== null
          ? {
              snr: snrVal,
              driftPercent: driftVal,
              cvPercent: cvVal,
              reasons: filteredQualityReasons
            }
          : undefined,
      evaluation:
        r.evaluation ||
        mudilabEvaluation ||
        (typeof r.auto_correct === 'boolean'
          ? {
              isCorrect: r.auto_correct,
              correctnessVerdict: r.auto_correct ? 'correct' : 'incorrect',
              complianceStatus: 'pass',
              note: r.correctness_note
            }
          : {
              isCorrect: null,
              correctnessVerdict: 'unverified',
              complianceStatus: 'not_evaluated',
              note: r.correctness_note
            })
    };
  });

  const candidates: Array<Record<string, any>> = loadedPayload && Array.isArray(loadedPayload.candidates)
    ? loadedPayload.candidates
    : [];

  const mudilabAggregates: MudilabStrategyAggregate[] = useMemo(() => {
    if (!loadedPayload) return [];
    const rawList = Array.isArray(loadedPayload.aggregates)
      ? loadedPayload.aggregates
      : Array.isArray(loadedPayload.summary)
        ? loadedPayload.summary
        : [];
    return rawList.filter(
      (item: any): item is MudilabStrategyAggregate =>
        Boolean(item && typeof item === 'object' && typeof item.strategyId === 'string' && typeof item.accuracy === 'number')
    );
  }, [loadedPayload]);

  interface CandidateExtraStats {
    attempts: number | null;
    correct: number | null;
    meanNetEnergyJ: number | null;
    meanJPerTok: number | null;
    meanTps: number | null;
    meanLatencyS: number | null;
  }

  const { paretoPartitions, candidateStatsMap } = useMemo(() => {
    const statsMap = new Map<string, CandidateExtraStats>();

    const normalizeDomain = (raw: unknown, execTarget: ExecutionTarget): EnergyDomain => {
      const s = typeof raw === 'string' ? raw.trim() : '';
      if (
        s === 'host_emi' ||
        s === 'host_rapl' ||
        s === 'gpu_nvml' ||
        s === 'external_meter' ||
        s === 'cloud_server' ||
        s === 'network_nic' ||
        s === 'simulated_physics' ||
        s === 'unavailable' ||
        s === 'cpu_package' ||
        s === 'gpu_device'
      ) {
        return s as EnergyDomain;
      }
      if (s.includes('cloud')) return 'cloud_server';
      if (s.includes('gpu')) return 'gpu_nvml';
      if (s.includes('rapl')) return 'host_rapl';
      if (s.includes('emi')) return 'host_emi';
      return (execTarget === 'cloud_model' ? 'cloud_server' : 'cpu_package') as EnergyDomain;
    };

    const resolveRunEnergyMethod = (matchRuns: BenchmarkResult[], domain: EnergyDomain, fallback?: unknown): string => {
      if (typeof fallback === 'string' && fallback.trim()) return fallback.trim();
      const nonEmpty = matchRuns
        .map((r) => r.grossEnergy?.method)
        .find((m) => typeof m === 'string' && m.trim() && m !== 'unavailable');
      if (nonEmpty) return nonEmpty;
      if (domain === 'cloud_server') return 'cloud_physics_c5';
      if (domain === 'unavailable') return 'unavailable';
      return 'measured';
    };

    // Build lookup from summary/aggregates + runs so exported candidates without all canonical fields get enriched cleanly
    const summaryLookup = new Map<string, Record<string, any>>();
    const summaryArr = Array.isArray(loadedPayload?.aggregates)
      ? loadedPayload.aggregates
      : Array.isArray(loadedPayload?.summary)
        ? loadedPayload.summary
        : [];
    for (const s of summaryArr) {
      if (s && typeof s === 'object') {
        const key = String(s.groupKey || s.id || s.target_id || `${s.model || s.model_name || ''}::${s.strategyId || ''}`);
        if (key) summaryLookup.set(key, s);
      }
    }

    const runsByLabel = new Map<string, BenchmarkResult[]>();
    for (const r of runs) {
      const lbl = r.modelName || r.modelTag || '';
      if (!lbl) continue;
      const list = runsByLabel.get(lbl) || [];
      list.push(r);
      runsByLabel.set(lbl, list);
    }

    if (candidates.length > 0) {
      const normalized = candidates.map((c, idx) => {
        const id = String(c.id || `cand-${idx}`);
        const label = String(c.label || c.modelName || c.id || `Candidate ${idx + 1}`);
        const summaryMatch = summaryLookup.get(id) || summaryLookup.get(label);
        const matchRuns = runsByLabel.get(label) || [];

        const executionTarget: ExecutionTarget =
          c.executionTarget === 'cloud_model' || summaryMatch?.executionTarget === 'cloud_model'
            ? 'cloud_model'
            : 'local_ollama';
        const domain = normalizeDomain(
          c.domain ?? c.energyDomain ?? c.energy_domain ?? summaryMatch?.energyDomain,
          executionTarget
        );

        const rawAcc =
          typeof c.accuracyScored === 'number'
            ? c.accuracyScored
            : typeof c.accuracy === 'number'
              ? (c.accuracy > 1 ? c.accuracy / 100 : c.accuracy)
              : typeof c.accuracyPct === 'number'
                ? c.accuracyPct / 100
                : typeof c.accuracy_percent === 'number'
                  ? c.accuracy_percent / 100
                  : typeof summaryMatch?.accuracy === 'number'
                    ? (summaryMatch.accuracy > 1 ? summaryMatch.accuracy / 100 : summaryMatch.accuracy)
                    : 0;
        const accuracyScored = Math.max(0, Math.min(1, Number.isFinite(rawAcc) ? rawAcc : 0));

        const meanGross =
          typeof c.meanEnergyPerAttemptJ === 'number'
            ? c.meanEnergyPerAttemptJ
            : typeof c.meanGrossEnergyJ === 'number'
              ? c.meanGrossEnergyJ
              : typeof c.meanEnergyJ === 'number'
                ? c.meanEnergyJ
                : typeof summaryMatch?.meanEnergyJ === 'number'
                  ? summaryMatch.meanEnergyJ
                  : null;

        const ecpcGross =
          typeof c.ecpcGrossJ === 'number'
            ? c.ecpcGrossJ
            : typeof c.energyPerCorrectJ === 'number'
              ? c.energyPerCorrectJ
              : typeof summaryMatch?.ecpcJ === 'number'
                ? summaryMatch.ecpcJ
                : null;

        const runIncValues = matchRuns
          .map((r) => r.incrementalJoules ?? null)
          .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
        const correctRunCount = matchRuns.filter(
          (r) => r.evaluation?.correctnessVerdict === 'correct' || r.evaluation?.isCorrect === true
        ).length;
        const derivedEcpcInc =
          correctRunCount > 0 && runIncValues.length > 0
            ? Number((runIncValues.reduce((a, b) => a + b, 0) / correctRunCount).toFixed(2))
            : null;
        const ecpcIncrementalJ =
          typeof c.ecpcIncrementalJ === 'number' ? c.ecpcIncrementalJ : derivedEcpcInc;

        const correctRuns = matchRuns.filter(
          (r) => r.evaluation?.correctnessVerdict === 'correct' || r.evaluation?.isCorrect === true
        );
        const correctTokensSum = correctRuns.reduce((acc, r) => acc + (r.completionTokens ?? 0), 0);
        const correctGrossSum = correctRuns
          .map((r) => r.totalJoules ?? r.grossEnergy?.joules ?? (typeof r.incrementalJoules === 'number' && r.incrementalJoules >= 0 ? r.incrementalJoules : null))
          .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0)
          .reduce((a, b) => a + b, 0);
        const derivedJPerTok =
          correctRuns.length > 0 && correctTokensSum > 0 && correctGrossSum > 0
            ? Number((correctGrossSum / correctTokensSum).toFixed(4))
            : null;
        const jPerTok =
          typeof c.energyPerOutputTokenCorrectResponsesJ === 'number'
            ? c.energyPerOutputTokenCorrectResponsesJ
            : typeof c.epclJPerToken === 'number'
              ? c.epclJPerToken
              : derivedJPerTok;

        const tpsValues = matchRuns
          .map((r) => r.tokensPerSecond)
          .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
        const meanTps =
          typeof c.meanTokensPerSec === 'number'
            ? c.meanTokensPerSec
            : tpsValues.length > 0
              ? Number((tpsValues.reduce((a, b) => a + b, 0) / tpsValues.length).toFixed(1))
              : null;

        const rawMeanLatMs =
          typeof c.meanLatencyMs === 'number'
            ? c.meanLatencyMs
            : typeof summaryMatch?.meanLatencyMs === 'number'
              ? summaryMatch.meanLatencyMs
              : null;

        const ci95: [number, number] =
          Array.isArray(c.ci95Accuracy) && c.ci95Accuracy.length === 2
            ? [Number(c.ci95Accuracy[0]), Number(c.ci95Accuracy[1])]
            : Array.isArray(summaryMatch?.ci95) && summaryMatch.ci95.length === 2
              ? [Number(summaryMatch.ci95[0]), Number(summaryMatch.ci95[1])]
              : [0, 0];

        statsMap.set(id, {
          attempts:
            typeof c.totalAttempts === 'number'
              ? c.totalAttempts
              : typeof summaryMatch?.n === 'number'
                ? summaryMatch.n
                : matchRuns.length > 0
                  ? matchRuns.length
                  : null,
          correct:
            typeof c.correctCount === 'number'
              ? c.correctCount
              : typeof summaryMatch?.correct === 'number'
                ? summaryMatch.correct
                : matchRuns.length > 0
                  ? correctRunCount
                  : null,
          meanNetEnergyJ: ecpcIncrementalJ,
          meanJPerTok: jPerTok,
          meanTps,
          meanLatencyS: rawMeanLatMs !== null ? Number((rawMeanLatMs / 1000).toFixed(2)) : null
        });

        return {
          id,
          label,
          executionTarget,
          datasetId: String(c.datasetId || loadedPayload?.suiteName || loadedPayload?.suiteTitle || loadedPayload?.title || 'loaded-report'),
          datasetRevision: String(c.datasetRevision || '1.0.0'),
          split: String(c.split || 'suite'),
          scorerId: String(c.scorerId || 'deterministic-schema-suite'),
          scorerVersion: String(c.scorerVersion || '1.0.0'),
          energyMethod: resolveRunEnergyMethod(matchRuns, domain, c.energyMethod),
          evaluationLayer: (c.evaluationLayer || 'L2_deterministic') as MaefParetoEvaluationLayer,
          judgeCalibrationStatus: c.judgeCalibrationStatus ?? null,
          accuracyScored,
          coverage: typeof c.coverage === 'number' ? c.coverage : 1,
          energyPerCorrectJ: paretoEnergyAxis === 'mean' ? meanGross : ecpcGross,
          ecpcGrossJ: ecpcGross,
          ecpcIncrementalJ,
          energyPerOutputTokenCorrectResponsesJ: jPerTok,
          meanEnergyPerAttemptJ: meanGross,
          ci95Accuracy: ci95,
          domain
        };
      });

      return {
        paretoPartitions: computePartitionedParetoFrontiers(normalized),
        candidateStatsMap: statsMap
      };
    }

    // Support thesis_benchmark_*_report_*.json (`pareto_by_partition`)
    if (loadedPayload && Array.isArray(loadedPayload.pareto_by_partition) && loadedPayload.pareto_by_partition.length > 0) {
      const reportCandidates: any[] = [];
      for (const part of loadedPayload.pareto_by_partition) {
        if (!part || !Array.isArray(part.candidates)) continue;
        const partDomain = normalizeDomain(part.energy_domain, 'local_ollama');
        const partMethod = String(part.energy_method || 'measured');
        const envLabel = String(part.environment_label || part.environment_profile || loadedPayload.title || 'thesis-report');
        for (const c of part.candidates) {
          const cid = String(`${part.partition_id || partDomain}::${c.target_id || c.model_name}`);
          const acc = typeof c.accuracy_percent === 'number' ? Math.max(0, Math.min(1, c.accuracy_percent / 100)) : 0;
          const ecpcVal = typeof c.ecpc_verifiable_j === 'number' ? c.ecpc_verifiable_j : null;
          const meanNetVal = typeof c.net_or_modelled_energy_mean_j === 'number' ? c.net_or_modelled_energy_mean_j : null;
          const execTarget: ExecutionTarget =
            partDomain === 'cloud_server' || String(c.target_id || '').includes('cloud')
              ? 'cloud_model'
              : 'local_ollama';
          const ci95: [number, number] =
            typeof c.wilson_ci_low_pct === 'number' && typeof c.wilson_ci_high_pct === 'number'
              ? [c.wilson_ci_low_pct / 100, c.wilson_ci_high_pct / 100]
              : [0, 0];
          statsMap.set(cid, {
            attempts: null,
            correct: null,
            meanNetEnergyJ: meanNetVal,
            meanJPerTok: null,
            meanTps: null,
            meanLatencyS: null
          });
          reportCandidates.push({
            id: cid,
            label: String(c.model_name || c.target_id || cid),
            executionTarget: execTarget,
            datasetId: envLabel,
            datasetRevision: String(loadedPayload.schema_version || '1.0.0'),
            split: String(part.baseline_protocol || 'suite'),
            scorerId: 'deterministic-schema-suite',
            scorerVersion: '1.0.0',
            energyMethod: partMethod,
            evaluationLayer: 'L2_deterministic' as MaefParetoEvaluationLayer,
            judgeCalibrationStatus: null,
            accuracyScored: acc,
            coverage: 1,
            energyPerCorrectJ: paretoEnergyAxis === 'mean' ? (meanNetVal ?? ecpcVal) : ecpcVal,
            ecpcGrossJ: ecpcVal,
            ecpcIncrementalJ: meanNetVal,
            energyPerOutputTokenCorrectResponsesJ: null,
            meanEnergyPerAttemptJ: meanNetVal,
            ci95Accuracy: ci95,
            domain: partDomain
          });
        }
      }
      if (reportCandidates.length > 0) {
        return {
          paretoPartitions: computePartitionedParetoFrontiers(reportCandidates),
          candidateStatsMap: statsMap
        };
      }
    }

    // Support MUDILab bundle exports (`aggregates` + `runs`) or `thesis_benchmark` (`summary` + `runs`)
    if (mudilabAggregates.length > 0) {
      const normalized = mudilabAggregates.map((a) => {
        const id = a.groupKey;
        const label = `${a.model} · ${a.strategyId}`;
        const matchRuns = runsByLabel.get(label) || [];
        const executionTarget: ExecutionTarget = a.executionTarget === 'cloud_model' ? 'cloud_model' : 'local_ollama';
        const domain = normalizeDomain(a.energyDomain, executionTarget);
        const meanGross = typeof a.meanEnergyJ === 'number' ? a.meanEnergyJ : null;
        const ecpcGross = typeof a.ecpcJ === 'number' ? a.ecpcJ : null;
        const correctRuns = matchRuns.filter(
          (r) => r.evaluation?.correctnessVerdict === 'correct' || r.evaluation?.isCorrect === true
        );
        const runIncValues = matchRuns
          .map((r) => r.incrementalJoules ?? null)
          .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
        const ecpcInc =
          correctRuns.length > 0 && runIncValues.length > 0
            ? Number((runIncValues.reduce((x, y) => x + y, 0) / correctRuns.length).toFixed(2))
            : null;
        const corrTokensSum = correctRuns.reduce((acc, r) => acc + (r.completionTokens ?? 0), 0);
        const corrGrossSum = correctRuns
          .map((r) => r.totalJoules ?? r.grossEnergy?.joules ?? (typeof r.incrementalJoules === 'number' && r.incrementalJoules >= 0 ? r.incrementalJoules : null))
          .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0)
          .reduce((x, y) => x + y, 0);
        const epclTok =
          correctRuns.length > 0 && corrTokensSum > 0 && corrGrossSum > 0
            ? Number((corrGrossSum / corrTokensSum).toFixed(4))
            : null;
        const tpsValues = matchRuns
          .map((r) => r.tokensPerSecond)
          .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
        statsMap.set(id, {
          attempts: a.n,
          correct: a.correct,
          meanNetEnergyJ: ecpcInc,
          meanJPerTok: epclTok,
          meanTps: tpsValues.length > 0 ? Number((tpsValues.reduce((x, y) => x + y, 0) / tpsValues.length).toFixed(1)) : null,
          meanLatencyS: typeof a.meanLatencyMs === 'number' ? Number((a.meanLatencyMs / 1000).toFixed(2)) : null
        });
        return {
          id,
          label,
          executionTarget,
          datasetId: String(loadedPayload?.suiteTitle || loadedPayload?.suiteName || loadedPayload?.title || 'mudilab-report'),
          datasetRevision: '1.0.0',
          split: 'suite',
          scorerId: 'mudilab-oracle',
          scorerVersion: '2.1.1',
          energyMethod: resolveRunEnergyMethod(matchRuns, domain),
          evaluationLayer: 'L2_deterministic' as MaefParetoEvaluationLayer,
          judgeCalibrationStatus: null,
          accuracyScored: Math.max(0, Math.min(1, a.accuracy)),
          coverage: 1,
          energyPerCorrectJ: paretoEnergyAxis === 'mean' ? meanGross : ecpcGross,
          ecpcGrossJ: ecpcGross,
          ecpcIncrementalJ: ecpcInc,
          energyPerOutputTokenCorrectResponsesJ: epclTok,
          meanEnergyPerAttemptJ: meanGross,
          ci95Accuracy: a.ci95 || ([0, 0] as [number, number]),
          domain
        };
      });
      return {
        paretoPartitions: computePartitionedParetoFrontiers(normalized),
        candidateStatsMap: statsMap
      };
    }

    if (loadedPayload && Array.isArray(loadedPayload.summary) && loadedPayload.summary.length > 0 && loadedPayload.summary[0]?.target_id) {
      const normalized = loadedPayload.summary.map((s: any, idx: number) => {
        const id = String(s.target_id || `sum-${idx}`);
        const executionTarget: ExecutionTarget =
          s.target_type === 'cloud_model' || String(s.target_type || '').includes('cloud')
            ? 'cloud_model'
            : 'local_ollama';
        const domain = normalizeDomain(
          String(s.energy_basis || '').includes('cloud') ? 'cloud_server' : s.energy_domain,
          executionTarget
        );
        const acc = typeof s.accuracy_percent === 'number' ? Math.max(0, Math.min(1, s.accuracy_percent / 100)) : 0;
        const total = typeof s.total_runs === 'number' ? s.total_runs : null;
        const verifiable = typeof s.verifiable_runs === 'number' ? s.verifiable_runs : total;
        const coverage = total && total > 0 && verifiable !== null ? Math.min(1, verifiable / total) : 1;
        const meanGross = typeof s.gross_energy_mean_j === 'number' ? s.gross_energy_mean_j : null;
        const ecpcVal = typeof s.ecpc_verifiable_j === 'number' ? s.ecpc_verifiable_j : null;
        const netMean = typeof s.net_or_modelled_energy_mean_j === 'number' ? s.net_or_modelled_energy_mean_j : null;
        const matchedSummaryRuns = runs.filter(
          (r) => (r as any).target_id === id || r.modelName === String(s.model_name || '')
        );
        const summaryCorrectRuns = matchedSummaryRuns.filter(
          (r) => r.evaluation?.correctnessVerdict === 'correct' || r.evaluation?.isCorrect === true
        );
        const summaryCorrTok = summaryCorrectRuns.reduce((acc, r) => acc + (r.completionTokens ?? 0), 0);
        const summaryCorrEnergy = summaryCorrectRuns
          .map((r) => r.totalJoules ?? r.grossEnergy?.joules ?? (typeof r.incrementalJoules === 'number' && r.incrementalJoules >= 0 ? r.incrementalJoules : null))
          .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0)
          .reduce((a, b) => a + b, 0);
        const summaryJPerTok =
          summaryCorrectRuns.length > 0 && summaryCorrTok > 0 && summaryCorrEnergy > 0
            ? Number((summaryCorrEnergy / summaryCorrTok).toFixed(4))
            : null;
        statsMap.set(id, {
          attempts: total,
          correct: typeof s.correct_runs === 'number' ? s.correct_runs : null,
          meanNetEnergyJ: netMean,
          meanJPerTok: summaryJPerTok ?? (typeof s.energy_per_token_mean_j === 'number' ? Number(s.energy_per_token_mean_j.toFixed(4)) : null),
          meanTps: null,
          meanLatencyS: typeof s.latency_mean_s === 'number' ? Number(s.latency_mean_s.toFixed(2)) : null
        });
        return {
          id,
          label: String(s.model_name || s.target_id || `Model ${idx + 1}`),
          executionTarget,
          datasetId: String(loadedPayload?.metadata?.suite_name || loadedPayload?.title || 'thesis-benchmark'),
          datasetRevision: String(loadedPayload?.schema_version || '1.0.0'),
          split: String(s.baseline_protocol || 'suite'),
          scorerId: 'thesis-benchmark-suite',
          scorerVersion: '1.0.0',
          energyMethod: String(s.energy_basis || (domain === 'cloud_server' ? 'cloud_modelled' : 'measured')),
          evaluationLayer: 'L2_deterministic' as MaefParetoEvaluationLayer,
          judgeCalibrationStatus: null,
          accuracyScored: acc,
          coverage,
          energyPerCorrectJ: paretoEnergyAxis === 'mean' ? meanGross : ecpcVal,
          ecpcGrossJ: ecpcVal,
          ecpcIncrementalJ: netMean,
          energyPerOutputTokenCorrectResponsesJ: summaryJPerTok,
          meanEnergyPerAttemptJ: meanGross,
          ci95Accuracy: [0, 0] as [number, number],
          domain
        };
      });
      return {
        paretoPartitions: computePartitionedParetoFrontiers(normalized),
        candidateStatsMap: statsMap
      };
    }

    if (runs.length === 0) {
      return { paretoPartitions: [] as ParetoPartitionGroup[], candidateStatsMap: statsMap };
    }

    const grouped = new Map<string, {
      label: string;
      executionTarget: ExecutionTarget;
      domain: EnergyDomain;
      energyMethod: string;
      evaluationLayer: MaefParetoEvaluationLayer;
      scorerId: string;
      runs: BenchmarkResult[];
    }>();

    for (const run of runs) {
      const label = run.modelName || run.modelTag || 'unknown-model';
      const isCloudSource =
        run.sourceMode === 'cloud_api_live' ||
        run.sourceMode === 'cloud_simulator' ||
        String(run.sourceMode).includes('cloud');
      const executionTarget: ExecutionTarget = isCloudSource ? 'cloud_model' : 'local_ollama';
      const domain: EnergyDomain = (run.grossEnergy?.domain || (isCloudSource ? 'cloud_server' : 'cpu_package')) as EnergyDomain;
      const energyMethod = String(run.grossEnergy?.method || run.sourceMode || 'measured');
      const rawLayer = run.evaluation?.activeEvaluationLayer;
      const evaluationLayer: MaefParetoEvaluationLayer =
        rawLayer && rawLayer !== 'none' ? rawLayer : 'L2_deterministic';
      const scorerId = run.evaluation?.scorerId || 'schema-validator';
      const key = `${label}__${executionTarget}__${evaluationLayer}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.runs.push(run);
        if (existing.domain === 'unavailable' && domain !== 'unavailable') {
          existing.domain = domain;
          existing.energyMethod = energyMethod;
        }
      } else {
        grouped.set(key, {
          label,
          executionTarget,
          domain,
          energyMethod,
          evaluationLayer,
          scorerId,
          runs: [run]
        });
      }
    }

    const datasetLabel = String(loadedPayload?.suiteName || loadedPayload?.title || 'loaded-report');
    const derivedCandidates = Array.from(grouped.entries()).map(([key, grp]) => {
      const totalAttempts = grp.runs.length;
      const scoredRuns = grp.runs.filter(
        r =>
          r.evaluation &&
          (r.evaluation.correctnessVerdict === 'correct' ||
            r.evaluation.correctnessVerdict === 'incorrect' ||
            typeof r.evaluation.isCorrect === 'boolean')
      );
      const correctRuns = scoredRuns.filter(
        r => r.evaluation?.correctnessVerdict === 'correct' || r.evaluation?.isCorrect === true
      );
      const accuracyScored = scoredRuns.length > 0 ? correctRuns.length / scoredRuns.length : 0;
      const coverage = totalAttempts > 0 ? scoredRuns.length / totalAttempts : 0;

      const grossValues = grp.runs
        .map(r => r.totalJoules ?? r.grossEnergy?.joules ?? null)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0);

      const incValues = grp.runs
        .map(r => r.incrementalJoules ?? null)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

      const tpsValues = grp.runs
        .map(r => r.tokensPerSecond)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);

      const latValues = grp.runs
        .map(r => {
          const rx = r as any;
          return typeof rx.latency_s === 'number'
            ? rx.latency_s
            : typeof rx.latencyMs === 'number'
              ? rx.latencyMs / 1000
              : typeof rx.totalLatencyMs === 'number'
                ? rx.totalLatencyMs / 1000
                : null;
        })
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);

      const meanEnergyPerAttemptJ =
        grossValues.length > 0
          ? Number((grossValues.reduce((a, b) => a + b, 0) / grossValues.length).toFixed(2))
          : null;

      const ecpcGrossJ =
        correctRuns.length > 0 && grossValues.length > 0
          ? Number((grossValues.reduce((a, b) => a + b, 0) / correctRuns.length).toFixed(2))
          : null;

      const ecpcIncrementalJ =
        correctRuns.length > 0 && incValues.length > 0
          ? Number((incValues.reduce((a, b) => a + b, 0) / correctRuns.length).toFixed(2))
          : null;

      const correctTokensSum = correctRuns.reduce((acc, r) => acc + (r.completionTokens ?? 0), 0);
      const correctGrossSum = correctRuns
        .map(r => r.totalJoules ?? r.grossEnergy?.joules ?? (typeof r.incrementalJoules === 'number' && r.incrementalJoules >= 0 ? r.incrementalJoules : null))
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0)
        .reduce((a, b) => a + b, 0);

      const epclTok =
        correctRuns.length > 0 && correctTokensSum > 0 && correctGrossSum > 0
          ? Number((correctGrossSum / correctTokensSum).toFixed(4))
          : null;

      const allOutTokensSum = grp.runs.reduce((acc, r) => acc + (r.completionTokens ?? 0), 0);
      const allGrossSum = grossValues.reduce((a, b) => a + b, 0);
      const fallbackJPerTok =
        allOutTokensSum > 0 && allGrossSum > 0 ? Number((allGrossSum / allOutTokensSum).toFixed(4)) : null;

      statsMap.set(key, {
        attempts: totalAttempts,
        correct: correctRuns.length,
        meanNetEnergyJ:
          incValues.length > 0
            ? Number((incValues.reduce((a, b) => a + b, 0) / incValues.length).toFixed(2))
            : null,
        meanJPerTok: epclTok ?? fallbackJPerTok,
        meanTps:
          tpsValues.length > 0
            ? Number((tpsValues.reduce((a, b) => a + b, 0) / tpsValues.length).toFixed(1))
            : null,
        meanLatencyS:
          latValues.length > 0
            ? Number((latValues.reduce((a, b) => a + b, 0) / latValues.length).toFixed(2))
            : null
      });

      return {
        id: key,
        label: grp.label,
        executionTarget: grp.executionTarget,
        datasetId: datasetLabel,
        datasetRevision: '1.0.0',
        split: 'suite',
        scorerId: grp.scorerId,
        scorerVersion: '1.0.0',
        energyMethod: grp.energyMethod,
        evaluationLayer: grp.evaluationLayer,
        judgeCalibrationStatus: null,
        accuracyScored,
        coverage,
        energyPerCorrectJ: paretoEnergyAxis === 'mean' ? meanEnergyPerAttemptJ : ecpcGrossJ,
        ecpcGrossJ,
        ecpcIncrementalJ,
        energyPerOutputTokenCorrectResponsesJ: epclTok,
        meanEnergyPerAttemptJ,
        ci95Accuracy: [0, 0] as [number, number],
        domain: grp.domain
      };
    });

    return {
      paretoPartitions: computePartitionedParetoFrontiers(derivedCandidates),
      candidateStatsMap: statsMap
    };
  }, [candidates, mudilabAggregates, runs, loadedPayload, paretoEnergyAxis]);

  const activePartition = useMemo(() => {
    if (paretoPartitions.length === 0) return null;
    const explicit = selectedPartitionKey
      ? paretoPartitions.find(p => p.partitionKey === selectedPartitionKey)
      : undefined;
    if (explicit) return explicit;
    // Pick the partition with measurable domain and the most plottable Pareto points by default
    const scored = [...paretoPartitions].sort((a, b) => {
      const aAvail = a.domain !== 'unavailable' ? 1 : 0;
      const bAvail = b.domain !== 'unavailable' ? 1 : 0;
      if (aAvail !== bAvail) return bAvail - aAvail;
      const aPlot = a.candidates.filter(c => c.energyPerCorrectJ !== null && Number.isFinite(c.energyPerCorrectJ)).length;
      const bPlot = b.candidates.filter(c => c.energyPerCorrectJ !== null && Number.isFinite(c.energyPerCorrectJ)).length;
      if (aPlot !== bPlot) return bPlot - aPlot;
      const aMean = a.candidates.filter(c => c.meanEnergyPerAttemptJ !== null && c.meanEnergyPerAttemptJ > 0).length;
      const bMean = b.candidates.filter(c => c.meanEnergyPerAttemptJ !== null && c.meanEnergyPerAttemptJ > 0).length;
      if (aMean !== bMean) return bMean - aMean;
      return b.candidates.length - a.candidates.length;
    });
    return scored[0];
  }, [paretoPartitions, selectedPartitionKey]);

  const rankedCandidates = useMemo(() => {
    if (!activePartition) return [];
    return [...activePartition.candidates].sort((a, b) => {
      if (a.isOnFrontier !== b.isOnFrontier) return a.isOnFrontier ? -1 : 1;
      if (Math.abs(b.accuracyScored - a.accuracyScored) > 1e-6) {
        return b.accuracyScored - a.accuracyScored;
      }
      const eA = a.energyPerCorrectJ ?? a.meanEnergyPerAttemptJ ?? Number.POSITIVE_INFINITY;
      const eB = b.energyPerCorrectJ ?? b.meanEnergyPerAttemptJ ?? Number.POSITIVE_INFINITY;
      return eA - eB;
    });
  }, [activePartition]);

  useEffect(() => {
    if (!isParetoModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsParetoModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isParetoModalOpen]);

  const renderParetoChartSvg = (part: ParetoPartitionGroup, expanded: boolean) => {
    const W = expanded ? 800 : 420;
    const H = expanded ? 380 : 190;
    const padL = expanded ? 64 : 48;
    const padR = expanded ? 32 : 24;
    const padT = expanded ? 28 : 20;
    const padB = expanded ? 56 : 42;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const getEnergyValue = (c: ParetoPartitionGroup['candidates'][number]): number | null => {
      if (paretoEnergyAxis === 'mean') {
        const val = c.meanEnergyPerAttemptJ ?? c.energyPerCorrectJ;
        return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : null;
      }
      return typeof c.energyPerCorrectJ === 'number' && Number.isFinite(c.energyPerCorrectJ)
        ? c.energyPerCorrectJ
        : null;
    };

    const plottable = part.candidates.filter(c => getEnergyValue(c) !== null);
    const maxEnergy = Math.max(1, ...plottable.map(c => getEnergyValue(c) ?? 0));
    const xPadMax = maxEnergy * 1.15;
    const frontierPts = plottable
      .filter(c => c.isOnFrontier)
      .sort((a, b) => (getEnergyValue(a) ?? 0) - (getEnergyValue(b) ?? 0))
      .map(c => {
        const x = padL + ((getEnergyValue(c) ?? 0) / xPadMax) * plotW;
        const y = padT + (1 - c.accuracyScored) * plotH;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      });

    const yTicks = expanded ? [0, 0.25, 0.5, 0.75, 1] : [0, 0.5, 1];
    const xTickFractions = expanded ? [0, 0.25, 0.5, 0.75, 1] : [0, 0.5, 1];
    const fontAxis = expanded ? 11 : 8;
    const fontLabel = expanded ? 11 : 7.5;
    const fontTitle = expanded ? 12 : 8.5;

    const compactLabel = (raw: string) => {
      if (expanded || raw.length <= 26) return raw;
      return `${raw.slice(0, 24)}…`;
    };

    return (
      <svg viewBox={`0 0 ${W} ${H}`} className={`w-full overflow-visible ${expanded ? 'h-[360px] sm:h-[420px]' : 'h-56'}`}>
        {/* Axes */}
        <line x1={padL} y1={padT + plotH} x2={W - padR} y2={padT + plotH} stroke="#334155" strokeWidth="1.2" />
        <line x1={padL} y1={padT} x2={padL} y2={padT + plotH} stroke="#334155" strokeWidth="1.2" />

        {/* Y Gridlines & Labels */}
        {yTicks.map(frac => {
          const yPos = padT + (1 - frac) * plotH;
          return (
            <g key={`y-${frac}`}>
              {frac > 0 && (
                <line
                  x1={padL}
                  y1={yPos}
                  x2={W - padR}
                  y2={yPos}
                  stroke="#1e293b"
                  strokeDasharray="3,3"
                  strokeWidth="0.8"
                />
              )}
              <text x={padL - 8} y={yPos + 3} fill="#64748b" fontSize={fontAxis} textAnchor="end">
                {Math.round(frac * 100)}%
              </text>
            </g>
          );
        })}

        {/* X Ticks & Vertical Gridlines */}
        {xTickFractions.map(frac => {
          const xPos = padL + frac * plotW;
          return (
            <g key={`x-${frac}`}>
              {expanded && frac > 0 && (
                <line
                  x1={xPos}
                  y1={padT}
                  x2={xPos}
                  y2={padT + plotH}
                  stroke="#1e293b"
                  strokeDasharray="3,3"
                  strokeWidth="0.7"
                />
              )}
              <text x={xPos} y={padT + plotH + (expanded ? 18 : 13)} fill="#64748b" fontSize={fontAxis} textAnchor="middle">
                {(xPadMax * frac).toFixed(1)} J
              </text>
            </g>
          );
        })}

        {/* Axis Titles */}
        <text x={padL + plotW / 2} y={H - (expanded ? 12 : 8)} fill="#94a3b8" fontSize={fontTitle} textAnchor="middle">
          {paretoEnergyAxis === 'mean'
            ? (lang === 'it' ? 'Energia Media per Run (J — minore è meglio) →' : 'Mean Energy per Run (J — lower is better) →')
            : (lang === 'it' ? 'ECPC — Energia per Risposta Corretta (J — minore è meglio) →' : 'ECPC — Energy per Correct Answer (J — lower is better) →')}
        </text>
        <text
          x={expanded ? 16 : 12}
          y={padT + plotH / 2}
          fill="#94a3b8"
          fontSize={fontTitle}
          textAnchor="middle"
          transform={`rotate(-90 ${expanded ? 16 : 12} ${padT + plotH / 2})`}
        >
          {lang === 'it' ? 'Accuratezza (%) ↑' : 'Accuracy (%) ↑'}
        </text>

        {/* Pareto Frontier Polyline */}
        {frontierPts.length > 1 && (
          <polyline
            points={frontierPts.join(' ')}
            fill="none"
            stroke="#10b981"
            strokeWidth={expanded ? 2.2 : 1.6}
            strokeDasharray="5,4"
          />
        )}

        {/* Points */}
        {plottable.map((c, ptIdx) => {
          const eVal = getEnergyValue(c) ?? 0;
          const x = padL + (eVal / xPadMax) * plotW;
          const y = padT + (1 - c.accuracyScored) * plotH;
          const nearRight = x > padL + plotW * 0.62;
          const labelYOffset = ptIdx % 2 === 0 ? -(expanded ? 10 : 7) : (expanded ? 15 : 10);
          return (
            <g key={c.id}>
              <title>
                {`${c.label}: ${(c.accuracyScored * 100).toFixed(1)}% | ${eVal.toFixed(2)} J${c.isOnFrontier ? ' (Pareto Frontier)' : ''}`}
              </title>
              <circle
                cx={x}
                cy={y}
                r={c.isOnFrontier ? (expanded ? 7.5 : 5.5) : (expanded ? 5.5 : 4)}
                fill={c.isOnFrontier ? '#10b981' : '#64748b'}
                stroke={c.isOnFrontier ? '#a7f3d0' : '#94a3b8'}
                strokeWidth={expanded ? 2 : 1.5}
              />
              <text
                x={nearRight ? x - (expanded ? 10 : 7) : x + (expanded ? 10 : 7)}
                y={Math.max(padT + 10, Math.min(padT + plotH - 5, y + labelYOffset))}
                textAnchor={nearRight ? 'end' : 'start'}
                fill={c.isOnFrontier ? '#34d399' : '#cbd5e1'}
                fontSize={fontLabel}
                fontWeight="bold"
              >
                {compactLabel(c.label)} ({(c.accuracyScored * 100).toFixed(0)}%, {eVal.toFixed(1)}J)
              </text>
            </g>
          );
        })}
      </svg>
    );
  };

  const exportableCandidates = useMemo<Array<Record<string, unknown>>>(() => {
    if (paretoPartitions.length > 0) {
      return paretoPartitions.flatMap((p) =>
        p.candidates.map((c) => c as unknown as Record<string, unknown>)
      );
    }
    return candidates;
  }, [paretoPartitions, candidates]);

  const handleDownloadHtmlReport = () => {
    if (!loadedPayload) return;
    const html = buildStandaloneHtmlReport({
      title: String(loadedPayload.title || loadedPayload.modelName || 'CasualWatt Report'),
      generatedAtUtc: String(loadedPayload.savedAtUtc || loadedPayload.wallTimeUtc || new Date().toISOString()),
      runs,
      candidates: exportableCandidates
    });
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${String(loadedPayload.fileId || 'casualwatt_report')}.html`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadJson = () => {
    if (!loadedPayload) return;
    const blob = new Blob([JSON.stringify(loadedPayload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${String(loadedPayload.fileId || 'casualwatt_report')}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadCsv = () => {
    if (selectedSummary?.source === 'server') {
      window.location.assign(`/api/results/${encodeURIComponent(selectedSummary.fileId)}/csv`);
      return;
    }
    if (runs.length === 0) return;
    const csv = exportCanonicalRunsToCsv(runs);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${String(loadedPayload?.fileId || 'casualwatt_results')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const driveArtifacts = useMemo<DriveExportArtifact[]>(() => {
    if (!loadedPayload) return [];
    const baseName = String(loadedPayload.fileId || 'casualwatt_report').replace(/[^a-zA-Z0-9._-]/g, '_');
    const reportTitle = String(loadedPayload.title || loadedPayload.modelName || 'CasualWatt Report');
    const generatedAtUtc = String(
      loadedPayload.savedAtUtc || loadedPayload.wallTimeUtc || new Date().toISOString()
    );
    const items: DriveExportArtifact[] = [
      {
        id: 'html',
        label: lang === 'it' ? 'Report HTML' : 'HTML Report',
        fileName: `${baseName}.html`,
        mimeType: 'text/html;charset=utf-8',
        description: `CasualWatt Standalone HTML Report: ${reportTitle}`,
        getContent: () =>
          buildStandaloneHtmlReport({
            title: reportTitle,
            generatedAtUtc,
            runs,
            candidates: exportableCandidates
          })
      },
      {
        id: 'json',
        label: 'JSON',
        fileName: `${baseName}.json`,
        mimeType: 'application/json;charset=utf-8',
        description: `CasualWatt Canonical JSON Payload: ${reportTitle}`,
        getContent: () => JSON.stringify(loadedPayload, null, 2)
      }
    ];
    if (runs.length > 0) {
      items.push({
        id: 'csv',
        label: 'CSV',
        fileName: `${baseName}.csv`,
        mimeType: 'text/csv;charset=utf-8',
        description: `CasualWatt Canonical Runs CSV: ${reportTitle}`,
        getContent: () => exportCanonicalRunsToCsv(runs)
      });
    }
    return items;
  }, [loadedPayload, runs, exportableCandidates, lang]);

  return (
    <div className="space-y-6">
      <GoogleDriveExporter
        lang={lang}
        artifacts={driveArtifacts}
        contextLabel={loadedPayload ? String(loadedPayload.fileId || 'Report') : undefined}
        emptyMessage={
          lang === 'it'
            ? 'Seleziona un risultato dall’archivio qui sotto oppure carica un file JSON/JSONL per esportarlo nel tuo Google Drive.'
            : 'Select a saved result below or upload a JSON/JSONL file to export it to your Google Drive.'
        }
      />

      {/* Header */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-black text-white flex items-center gap-2">
            <FileBarChart2 className="w-5 h-5 text-emerald-400" />
            {lang === 'it' ? 'Pagina Web Lettura Risultati & Report Salvati' : 'Saved Result Files & Interactive Web Report Viewer'}
          </h2>
          <p className="text-xs text-slate-400 mt-1 max-w-2xl">
            {lang === 'it'
              ? 'Consulta i file risultati archiviati in casualwatt_v2_runs/ui_results/ o sul Sensor Bridge, carica file .json/.jsonl locali ed esporta report HTML autonomi o CSV canonici.'
              : 'Browse result files stored in casualwatt_v2_runs/ui_results/ or on the Python Bridge, load local .json/.jsonl files, and export standalone HTML reports or canonical CSV.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title={lang === 'it' ? 'Apri e visualizza un file risultati .json o .jsonl dal tuo PC' : 'Load and inspect a .json or .jsonl results file from disk'}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold border border-slate-700"
          >
            <Upload className="w-3.5 h-3.5 text-amber-400" />
            {lang === 'it' ? 'Carica File (.json/.jsonl)' : 'Load Local File'}
          </button>
          <button
            type="button"
            onClick={refreshFiles}
            title={lang === 'it' ? 'Ricarica l’elenco dei file salvati in ui_results/ e dal Bridge Python' : 'Refresh saved result files from ui_results/ and Python Bridge'}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoadingList ? 'animate-spin' : ''}`} />
            {lang === 'it' ? 'Aggiorna Archivio' : 'Refresh Archive'}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.jsonl"
            onChange={handleLocalFileUpload}
            className="hidden"
          />
        </div>
      </div>

      <SensorCalibrationNotice lang={lang} />

      {uploadError && (
        <div className="bg-rose-950/50 border border-rose-500/40 text-rose-200 rounded-xl p-3 text-xs">
          {uploadError}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Sidebar: Saved Files List */}
        <div className="lg:col-span-4 bg-slate-900/80 border border-slate-800 rounded-2xl p-4 shadow-xl space-y-3">
          <div className="flex items-center justify-between border-b border-slate-800 pb-2">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
              {lang === 'it' ? `File Archiviati (${files.length})` : `Archived Files (${files.length})`}
            </span>
            <span className="text-[10px] font-mono text-slate-500">ui_results/*.json</span>
          </div>

          {files.length > 0 ? (
            <div className="space-y-2 max-h-[540px] overflow-y-auto pr-1">
              {files.map((f) => {
                const isActive = selectedSummary?.fileId === f.fileId && selectedSummary?.source === f.source;
                return (
                  <button
                    key={`${f.source}:${f.fileId}`}
                    type="button"
                    onClick={() => handleSelectFile(f)}
                    title={lang === 'it' ? `Carica report ${f.fileName} (${f.source})` : `Load report ${f.fileName} (${f.source})`}
                    className={`w-full text-left p-3 rounded-xl border transition-all ${
                      isActive
                        ? 'bg-emerald-950/50 border-emerald-500/60'
                        : 'bg-slate-950/60 border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-slate-900 text-teal-300 border border-slate-800">
                        {f.reportKind}
                      </span>
                      <span className="text-[10px] font-mono text-slate-500">{f.source}</span>
                    </div>
                    <p className="text-xs font-bold text-white truncate">{f.title}</p>
                    <p className="text-[10px] font-mono text-slate-400 mt-1 truncate">
                      {f.fileName} • {(f.sizeBytes / 1024).toFixed(1)} KB
                    </p>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="p-6 text-center text-xs text-slate-500">
              {lang === 'it'
                ? 'Nessun file salvato su disco ancora. Esegui un test o confronto per generare i primi file.'
                : 'No saved files on disk yet. Run a benchmark or comparison to create result files.'}
            </div>
          )}
        </div>

        {/* Right Main Area: Detailed Report Viewer */}
        <div className="lg:col-span-8 space-y-4">
          {loadedPayload ? (
            <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-4">
                <div>
                  <span className="text-[10px] font-mono uppercase tracking-wider text-emerald-400">
                    {String(loadedPayload.reportKind || 'REPORT')} • {String(loadedPayload.savedAtUtc || loadedPayload.wallTimeUtc || '')}
                  </span>
                  <h3 className="text-lg font-black text-white mt-0.5">
                    {String(loadedPayload.title || loadedPayload.modelName || loadedPayload.fileId || 'CasualWatt Report')}
                  </h3>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadHtmlReport}
                    title={lang === 'it' ? 'Scarica un report HTML autonomo pronto per la stampa o condivisione' : 'Download standalone HTML report ready for printing or sharing'}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold"
                  >
                    <FileCode className="w-3.5 h-3.5" /> HTML Report
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadCsv}
                    title={lang === 'it' ? 'Esporta le run canoniche in CSV con metriche energetiche, qualità e soglie Gate' : 'Export canonical runs to CSV including energy metrics, quality, and Gate thresholds'}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold border border-slate-700"
                  >
                    <Download className="w-3.5 h-3.5 text-emerald-400" /> CSV
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadJson}
                    title={lang === 'it' ? 'Scarica il bundle JSON completo con tutti i metadati della sessione' : 'Download full JSON payload with complete session metadata'}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold border border-slate-700"
                  >
                    <Download className="w-3.5 h-3.5 text-teal-400" /> JSON
                  </button>
                </div>
              </div>

              {/* Single Selected Test Pareto Chart + Classifica Modelli con i Dati */}
              {activePartition && (
                <div className="space-y-4">
                  <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-xs font-bold uppercase tracking-wider text-slate-200 flex items-center gap-1.5">
                        <Sparkles className="w-4 h-4 text-emerald-400" />
                        {lang === 'it'
                          ? 'Grafico di Pareto (Test Selezionato)'
                          : 'Pareto Frontier (Selected Test)'}
                      </h4>

                      <div className="flex flex-wrap items-center gap-2">
                        {paretoPartitions.length > 1 && (
                          <select
                            value={activePartition.partitionKey}
                            onChange={(e) => setSelectedPartitionKey(e.target.value)}
                            aria-label={lang === 'it' ? 'Seleziona partizione test' : 'Select test partition'}
                            title={lang === 'it' ? 'Cambia partizione per confrontare solo modelli con dominio e metodo omogenei' : 'Switch partition to compare models sharing homogeneous domain and method'}
                            className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-[10px] font-mono text-slate-200 focus:outline-none focus:border-emerald-500"
                          >
                            {paretoPartitions.map(p => (
                              <option key={p.partitionKey} value={p.partitionKey}>
                                {p.executionTarget} • {p.domain} ({p.energyMethod})
                              </option>
                            ))}
                          </select>
                        )}

                        <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 rounded-lg p-0.5 text-[10px] font-mono">
                          <button
                            type="button"
                            onClick={() => setParetoEnergyAxis('ecpc')}
                            title={lang === 'it' ? 'Asse X = ECPC: Joule necessari per ciascuna risposta corretta' : 'X-Axis = ECPC: Joules per verified correct answer'}
                            className={`px-2 py-1 rounded-md font-semibold transition-colors ${
                              paretoEnergyAxis === 'ecpc'
                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            ECPC (J/corretta)
                          </button>
                          <button
                            type="button"
                            onClick={() => setParetoEnergyAxis('mean')}
                            title={lang === 'it' ? 'Asse X = Energia media per singolo tentativo indipendentemente dalla correttezza' : 'X-Axis = Mean energy per attempt regardless of correctness'}
                            className={`px-2 py-1 rounded-md font-semibold transition-colors ${
                              paretoEnergyAxis === 'mean'
                                ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {lang === 'it' ? 'Energia Media (J/run)' : 'Mean Energy (J/run)'}
                          </button>
                        </div>
                      </div>
                    </div>

                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => setIsParetoModalOpen(true)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setIsParetoModalOpen(true);
                        }
                      }}
                      title={lang === 'it' ? 'Clicca per ingrandire il grafico in un pop-up' : 'Click to enlarge chart in pop-up'}
                      className="group bg-slate-900/70 border border-slate-800 hover:border-emerald-500/60 rounded-xl p-3.5 space-y-2 cursor-zoom-in transition-all"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono">
                        <span className="text-emerald-300 font-bold">
                          {activePartition.executionTarget} • {activePartition.domain} • {activePartition.energyMethod}
                        </span>
                        <span className="inline-flex items-center gap-1 text-slate-400 group-hover:text-emerald-300 transition-colors">
                          <ZoomIn className="w-3.5 h-3.5" />
                          {lang === 'it' ? 'Clicca per ingrandire' : 'Click to enlarge'}
                        </span>
                      </div>

                      {renderParetoChartSvg(activePartition, false)}

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-slate-400 pt-1 border-t border-slate-800/70">
                        <div className="flex items-center gap-3">
                          <span className="inline-flex items-center gap-1 text-emerald-300">
                            <span className="w-2 h-2 rounded-full bg-emerald-500 inline-block" />
                            {lang === 'it' ? 'Frontiera di Pareto' : 'Pareto Frontier'}
                          </span>
                          <span className="inline-flex items-center gap-1 text-slate-400">
                            <span className="w-2 h-2 rounded-full bg-slate-500 inline-block" />
                            {lang === 'it' ? 'Dominato' : 'Dominated'}
                          </span>
                        </div>
                        <span>
                          {lang === 'it' ? 'In alto a sinistra = migliore' : 'Top-left = optimal'}
                        </span>
                      </div>

                      {activePartition.candidates.every(c =>
                        paretoEnergyAxis === 'mean'
                          ? c.meanEnergyPerAttemptJ === null || !Number.isFinite(c.meanEnergyPerAttemptJ) || c.meanEnergyPerAttemptJ <= 0
                          : c.energyPerCorrectJ === null || !Number.isFinite(c.energyPerCorrectJ)
                      ) && (
                        <p className="text-[10px] font-mono text-amber-300/90">
                          {lang === 'it'
                            ? 'Nessun punto plottabile con ECPC (accuratezza 0% o energia UNAVAILABLE): prova il selettore "Energia Media (J/run)".'
                            : 'No plottable ECPC points (0% accuracy or energy UNAVAILABLE): try switching to "Mean Energy (J/run)".'}
                        </p>
                      )}
                    </div>
                  </div>

                  {mudilabAggregates.length > 0 && (
                    <MudilabParetoChart aggregates={mudilabAggregates} lang={lang} />
                  )}

                  {/* Classifica con i Dati sotto il Grafico di Pareto */}
                  <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-xs font-bold uppercase tracking-wider text-slate-200 flex items-center gap-1.5">
                        <Award className="w-4 h-4 text-emerald-400" />
                        {lang === 'it'
                          ? 'Classifica Modelli & Dati (Ordinata per Pareto, Accuratezza ed Energia)'
                          : 'Model Ranking & Metrics (Sorted by Pareto, Accuracy & Energy)'}
                      </h4>
                      <span className="text-[10px] font-mono text-slate-400">
                        {rankedCandidates.length} {rankedCandidates.length === 1 ? 'modello' : 'modelli'}
                      </span>
                    </div>

                    <div className="overflow-x-auto border border-slate-800 rounded-xl">
                      <table className="w-full text-left text-xs tabular-nums">
                        <thead className="bg-slate-950 text-[10px] uppercase text-slate-400 border-b border-slate-800">
                          <tr>
                            <th className="px-3 py-2">#</th>
                            <th className="px-3 py-2">{lang === 'it' ? 'Modello' : 'Model'}</th>
                            <th className="px-3 py-2">{lang === 'it' ? 'Accuratezza' : 'Accuracy'}</th>
                            <th className="px-3 py-2">{lang === 'it' ? 'ECPC (Lorda / Netta)' : 'ECPC (Gross / Net)'}</th>
                            <th className="px-3 py-2">{lang === 'it' ? 'Energia Media / Run' : 'Mean Energy / Run'}</th>
                            <th className="px-3 py-2">J/tok</th>
                            <th className="px-3 py-2">{lang === 'it' ? 'Velocità / Latenza' : 'Speed / Latency'}</th>
                            <th className="px-3 py-2">Pareto</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70 font-mono">
                          {rankedCandidates.map((c, idx) => {
                            const extra = candidateStatsMap.get(c.id);
                            const hasCi =
                              Array.isArray(c.ci95Accuracy) &&
                              (c.ci95Accuracy[0] > 0 || c.ci95Accuracy[1] > 0);
                            const ecpcGross = c.ecpcGrossJ ?? c.energyPerCorrectJ;
                            const ecpcNet = c.ecpcIncrementalJ ?? extra?.meanNetEnergyJ ?? null;
                            const jPerTok = c.energyPerOutputTokenCorrectResponsesJ ?? extra?.meanJPerTok ?? null;
                            return (
                              <tr
                                key={c.id}
                                className={c.isOnFrontier ? 'bg-emerald-950/20' : 'bg-slate-950/40'}
                              >
                                <td className="px-3 py-2 font-bold text-slate-300">
                                  {idx === 0 ? (
                                    <span className="text-amber-300">1°</span>
                                  ) : (
                                    <span>{idx + 1}°</span>
                                  )}
                                </td>
                                <td className="px-3 py-2 font-sans font-bold text-white">
                                  {c.label}
                                </td>
                                <td className="px-3 py-2 text-teal-300">
                                  <span className="font-bold">{(c.accuracyScored * 100).toFixed(1)}%</span>
                                  {extra?.attempts !== null && extra?.attempts !== undefined && extra?.correct !== null && extra?.correct !== undefined && (
                                    <span className="text-slate-400 text-[10px] ml-1.5">
                                      ({extra.correct}/{extra.attempts})
                                    </span>
                                  )}
                                  {hasCi && (
                                    <span className="text-slate-500 text-[10px] block">
                                      CI95 [{(c.ci95Accuracy[0] * 100).toFixed(0)}%, {(c.ci95Accuracy[1] * 100).toFixed(0)}%]
                                    </span>
                                  )}
                                </td>
                                <td className="px-3 py-2 text-emerald-300 font-bold">
                                  {ecpcGross !== null && ecpcGross !== undefined
                                    ? `${ecpcGross.toFixed(2)} J`
                                    : 'UNDEF'}
                                  {ecpcNet !== null && ecpcNet !== undefined && (
                                    <span className="text-slate-400 font-normal text-[10px] block">
                                      Net: {ecpcNet.toFixed(2)} J
                                    </span>
                                  )}
                                </td>
                                <td className="px-3 py-2 text-rose-300">
                                  {c.meanEnergyPerAttemptJ !== null && c.meanEnergyPerAttemptJ !== undefined
                                    ? `${c.meanEnergyPerAttemptJ.toFixed(2)} J`
                                    : '—'}
                                </td>
                                <td className="px-3 py-2 text-cyan-300">
                                  {jPerTok !== null && jPerTok !== undefined
                                    ? `${jPerTok.toFixed(4)} J/tok`
                                    : '—'}
                                </td>
                                <td className="px-3 py-2 text-slate-300">
                                  {extra?.meanTps !== null && extra?.meanTps !== undefined
                                    ? `${extra.meanTps} t/s`
                                    : '—'}
                                  {extra?.meanLatencyS !== null && extra?.meanLatencyS !== undefined && (
                                    <span className="text-slate-500 text-[10px] block">
                                      {extra.meanLatencyS} s
                                    </span>
                                  )}
                                </td>
                                <td className="px-3 py-2">
                                  {c.isOnFrontier ? (
                                    <span className="text-emerald-400 font-bold">FRONTIER</span>
                                  ) : (
                                    <span className="text-slate-500">—</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              {/* Runs Table + Detailed Transcript / Gate Breakdown */}
              {runs.length > 0 && (
                <div className="space-y-4">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                    <Activity className="w-4 h-4 text-teal-400" />
                    {lang === 'it' ? `Dettaglio Esecuzioni (${runs.length})` : `Run Telemetry & Quality Gate Breakdown (${runs.length})`}
                  </h4>

                  <div className="space-y-3">
                    {runs.map((r, i) => {
                      const rawStatus = resolveEffectiveRunQualityStatus(r);
                      const statusDesc = getQualityDisplayDescriptor(rawStatus, lang, {
                        domain: r.grossEnergy?.domain,
                        method: r.grossEnergy?.method,
                        isSimulated: r.isSimulated
                      });
                      const visibleReasons = filterUiQualityReasons(r.qualityMetrics?.reasons);
                      const derived = r.evaluation
                        ? computeEcpcMetrics({
                            totalJoules: r.totalJoules ?? r.grossEnergy?.joules ?? null,
                            incrementalJoules: r.incrementalJoules,
                            isCorrect: r.evaluation.isCorrect,
                            completionTokens: r.completionTokens ?? 0
                          })
                        : { ecpcJ: null, ecpcGrossJ: null, ecpcIncrementalJ: null, energyPerOutputTokenCorrectResponsesJ: null };
                      const evCompat = r.evaluation as (Record<string, unknown> | undefined);
                      const ecpcVal = r.evaluation?.ecpcGrossJ ?? r.evaluation?.ecpcJ ?? derived.ecpcGrossJ;
                      const ecpcIncVal = r.evaluation?.ecpcIncrementalJ ?? derived.ecpcIncrementalJ;
                      const perTokVal =
                        r.evaluation?.energyPerOutputTokenCorrectResponsesJ ??
                        (evCompat?.epclJPerToken as number | null | undefined) ??
                        derived.energyPerOutputTokenCorrectResponsesJ;
                      const overlapVal =
                        r.evaluation?.lexicalOverlapScore ??
                        (evCompat?.semanticSimilarityScore as number | null | undefined);
                      const grossVal = r.totalJoules ?? r.grossEnergy?.joules ?? null;
                      return (
                        <div key={r.id || r.runId || i} className="bg-slate-950/70 border border-slate-800 rounded-xl p-4 space-y-3 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className={`px-2 py-0.5 rounded font-bold border text-[10px] whitespace-nowrap shrink-0 ${statusDesc.pillClass}`}>
                                {statusDesc.label}
                              </span>
                              <span className="text-[10px] font-mono text-slate-400">raw_status: {rawStatus}</span>
                              {r.qualityMetrics?.gateThresholds && (
                                <span className="text-[10px] font-mono text-slate-400">
                                  · Gate: {r.qualityMetrics.gateThresholds.preset} (CV≤{r.qualityMetrics.gateThresholds.validMaxCvPercent}% / Drift≤{r.qualityMetrics.gateThresholds.validMaxDriftPercent}%)
                                </span>
                              )}
                              <span className="font-bold text-white">{r.modelName || r.modelTag}</span>
                            </div>
                            <span className="font-mono text-[11px] text-slate-400">{r.sourceMode}</span>
                          </div>

                          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 font-mono text-[11px] tabular-nums">
                            <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                              <span className="text-slate-400 block text-[10px]">Energia Totale (Lorda)</span>
                              <span className="text-rose-400 font-bold block">{grossVal !== null ? `${typeof grossVal === 'number' ? grossVal.toFixed(2) : grossVal} J` : 'UNAVAILABLE'}</span>
                              {r.cloudModelledEnergy?.tier && (
                                <span className="text-[9px] text-purple-300 block">{r.cloudModelledEnergy.tier}</span>
                              )}
                              {r.cloudModelledEnergy?.itEnergyJ !== null && r.cloudModelledEnergy?.itEnergyJ !== undefined && (
                                <span className="text-[9px] text-slate-400 block">
                                  IT {typeof r.cloudModelledEnergy.itEnergyJ === 'number' ? r.cloudModelledEnergy.itEnergyJ.toFixed(2) : r.cloudModelledEnergy.itEnergyJ} J + PUE {typeof r.cloudModelledEnergy.pueOverheadJ === 'number' ? r.cloudModelledEnergy.pueOverheadJ.toFixed(2) : (r.cloudModelledEnergy.pueOverheadJ ?? 0)} J
                                </span>
                              )}
                              {r.cloudTiming?.ttftE2eMs !== null && r.cloudTiming?.ttftE2eMs !== undefined && (
                                <span className="text-[9px] text-cyan-300 block">TTFT: {r.cloudTiming.ttftE2eMs} ms</span>
                              )}
                            </div>
                            <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                              <span className="text-slate-400 block text-[10px]">Energia Netta (AI)</span>
                              <span className="text-emerald-400 font-bold block">
                                {r.incrementalJoules !== null && r.incrementalJoules !== undefined ? `${typeof r.incrementalJoules === 'number' ? r.incrementalJoules.toFixed(2) : r.incrementalJoules} J` : 'N/A'}
                              </span>
                            </div>
                            <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                              <span className="text-slate-400 block text-[10px]">Network NIC</span>
                              {r.networkEnergy?.joules !== null && r.networkEnergy?.joules !== undefined ? (
                                <div className="space-y-0.5">
                                  <span className="text-teal-300 font-bold block">{r.networkEnergy.joules} J</span>
                                  <span className="text-[9px] text-amber-300 block font-mono">
                                    Modello, non validato su hardware
                                  </span>
                                  {r.networkEnergy.networkProfile?.modelFamily === 'power_model' && (
                                    <span className="text-[9px] text-teal-200/90 block font-mono">
                                      Base: {r.networkEnergy.networkProfile.baseloadEnergyJ} J | Dyn:{' '}
                                      {r.networkEnergy.networkProfile.dynamicEnergyJ} J
                                    </span>
                                  )}
                                  {r.networkEnergy.networkProfile?.temporalStatus === 'historical_legacy' && (
                                    <span className="text-[9px] text-amber-400 font-bold block font-mono">
                                      historical_legacy (pre-2020)
                                    </span>
                                  )}
                                  {r.networkEnergy.networkProfile?.technologySpecific === false && (
                                    <span className="text-[9px] text-rose-300 font-bold block font-mono">
                                      Media globale mista (no fibra/mobile)
                                    </span>
                                  )}
                                </div>
                              ) : (
                                <span className="text-slate-400 font-bold block">N/A (non stimata)</span>
                              )}
                            </div>
                            <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                              <span className="text-slate-400 block text-[10px]">Tokens &amp; Velocità</span>
                              <span className="text-white font-bold block text-[11px]">
                                Tokens tot: {r.totalTokens ?? ((r.promptTokens ?? 0) + (r.completionTokens ?? 0))}
                              </span>
                              <span className="text-slate-300 font-mono text-[10px] block">
                                In: {r.promptTokens ?? 0} | Out: {r.completionTokens ?? 0}
                              </span>
                              <span className="text-slate-400 text-[10px] block font-mono">
                                {r.tokensPerSecond ?? 0} t/s | J/tot: {r.joulesPerTotalToken !== null && r.joulesPerTotalToken !== undefined ? r.joulesPerTotalToken.toFixed(4) : '—'}
                              </span>
                            </div>
                            <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                              <span className="text-slate-400 block text-[10px]">Conformità &amp; Correttezza</span>
                              {r.evaluation ? (
                                <div className="space-y-0.5">
                                  <span className={`font-bold block text-[10px] ${
                                    r.evaluation.complianceStatus === 'pass'
                                      ? 'text-teal-300'
                                      : r.evaluation.complianceStatus === 'fail'
                                        ? 'text-amber-300'
                                        : 'text-slate-400'
                                  }`}>
                                    CONF: {(r.evaluation.complianceStatus || 'not_evaluated').toUpperCase()}
                                  </span>
                                  <span className={`font-bold block text-[10px] ${
                                    r.evaluation.correctnessVerdict === 'correct' || r.evaluation.isCorrect === true
                                      ? 'text-emerald-300'
                                      : r.evaluation.correctnessVerdict === 'incorrect' || r.evaluation.isCorrect === false
                                        ? 'text-rose-300'
                                        : 'text-slate-300'
                                  }`}>
                                    VERDICT: {(
                                      r.evaluation.correctnessVerdict ||
                                      (r.evaluation.isCorrect === true ? 'correct' : r.evaluation.isCorrect === false ? 'incorrect' : 'unverified')
                                    ).toUpperCase()}
                                  </span>
                                  {overlapVal !== null && overlapVal !== undefined && (
                                    <span className="text-indigo-300 text-[10px] block">
                                      LEX OVERLAP: {(overlapVal * 100).toFixed(0)}%
                                    </span>
                                  )}
                                </div>
                              ) : (
                                <span className="font-bold text-slate-400">Unscored</span>
                              )}
                            </div>
                            <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                              <span className="text-slate-400 block text-[10px]">EPCL / EPCP</span>
                              <span className="text-emerald-300 font-bold block">
                                {ecpcVal !== null && ecpcVal !== undefined
                                  ? `EPCL: ${typeof ecpcVal === 'number' ? ecpcVal.toFixed(2) : ecpcVal} J`
                                  : ecpcIncVal !== null && ecpcIncVal !== undefined
                                    ? `EPCL (Net): ${typeof ecpcIncVal === 'number' ? ecpcIncVal.toFixed(2) : ecpcIncVal} J`
                                    : `EPCL: UNDEF${r.evaluation?.correctnessVerdict === 'incorrect' || r.evaluation?.isCorrect === false ? ' (errata)' : r.evaluation?.correctnessVerdict === 'unverified' || r.evaluation?.isCorrect === null ? ' (unverified)' : ''}`}
                              </span>
                              <span className="text-teal-300 text-[10px] block">
                                EPCP: {perTokVal !== null && perTokVal !== undefined ? `${typeof perTokVal === 'number' ? perTokVal.toFixed(4) : perTokVal} J/tok` : 'UNDEF'}
                              </span>
                            </div>
                          </div>

                          {(() => {
                            const rx = r as any;
                            const pText = r.promptText || rx.prompt_id || rx.prompt || 'N/A';
                            const rText = r.responseSnippet || rx.response_text || rx.response || '—';
                            const tText = rx.thinkingText || rx.thinking_text;
                            const lat = rx.latency_s ?? (rx.latencyMs ? rx.latencyMs / 1000 : null);
                            const ev = rx.evaluation;
                            const noteStr = rx.correctness_note || ev?.note || '';
                            const match = String(noteStr).match(/expected=([^,\s]+)/i);
                            const expectedText = match ? match[1] : (rx.expected_output || rx.expectedGroundTruth || rx.expectedAnswer || null);
                            return (
                              <div className="space-y-2 mt-2">
                                {/* Row 1: Prompt */}
                                <div className="bg-slate-900/90 p-3 rounded-lg border border-slate-800 space-y-1">
                                  <div className="text-[10px] font-bold uppercase tracking-wider text-teal-400 flex items-center justify-between">
                                    <span>Prompt / Task ID: {pText}</span>
                                    <span className="text-[9px] font-mono text-slate-400">Tokens In: {r.promptTokens ?? '—'}</span>
                                  </div>
                                  <p className="text-[11px] font-mono text-slate-200 whitespace-pre-wrap break-words">{pText}</p>
                                </div>

                                {/* Row 2: Response */}
                                <div className="bg-slate-900/90 p-3 rounded-lg border border-slate-800 space-y-1">
                                  <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 flex items-center justify-between">
                                    <span>
                                      Model Response {expectedText && <span className="text-amber-300 font-normal lowercase">(risposta corretta: {expectedText})</span>}
                                    </span>
                                    <span className="text-[9px] font-mono text-slate-400">Tokens Out: {r.completionTokens ?? '—'} | Latency: {lat !== null ? `${lat.toFixed(2)}s` : '—'}</span>
                                  </div>
                                  <p className="text-[11px] font-mono text-slate-300 whitespace-pre-wrap break-words max-h-56 overflow-y-auto">{rText}</p>
                                  {tText && (
                                    <details className="text-[10px] font-mono text-slate-400 mt-1 border-t border-slate-800 pt-1">
                                      <summary className="cursor-pointer text-amber-300 font-bold">Show Thinking / Chain-of-Thought</summary>
                                      <p className="mt-1 text-slate-400 whitespace-pre-wrap max-h-40 overflow-y-auto">{tText}</p>
                                    </details>
                                  )}
                                </div>
                              </div>
                            );
                          })()}

                          {(r.phaseBreakdown || runs.length === 1) && (
                            <div className="pt-2">
                              <PhaseBreakdownPanel breakdown={r.phaseBreakdown} lang={lang} compact />
                            </div>
                          )}

                          {visibleReasons.length > 0 && (
                            <div className="flex items-start gap-2 text-[11px] font-mono text-slate-400">
                              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                              <span>{visibleReasons.join(' • ')}</span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {runs.length === 0 && candidates.length === 0 && paretoPartitions.length === 0 && (
                <pre className="bg-slate-950 border border-slate-800 rounded-xl p-4 text-xs font-mono text-teal-300 overflow-x-auto max-h-96">
                  {JSON.stringify(loadedPayload, null, 2)}
                </pre>
              )}
            </div>
          ) : (
            <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-12 text-center space-y-3">
              <Cloud className="w-10 h-10 text-slate-600 mx-auto" />
              <h3 className="text-sm font-bold text-slate-300">
                {lang === 'it' ? 'Seleziona un file o carica un risultato' : 'Select a saved file or load a local result'}
              </h3>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                {lang === 'it'
                  ? 'Tutti i benchmark singoli, le suite schema e i confronti multi-modello vengono salvati automaticamente in formato JSON e CSV per essere ispezionati qui.'
                  : 'Single runs, schema suites, and multi-model comparisons are automatically persisted as JSON and CSV files for inspection here.'}
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Enlarged Pareto Chart Pop-up Modal */}
      {isParetoModalOpen && activePartition && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setIsParetoModalOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label={lang === 'it' ? 'Grafico di Pareto Ingrandito' : 'Enlarged Pareto Chart'}
        >
          <div
            className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl max-w-5xl w-full max-h-[92vh] overflow-y-auto p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 pb-3">
              <div>
                <div className="text-[10px] font-mono uppercase tracking-wider text-emerald-400">
                  {activePartition.executionTarget} • {activePartition.domain} • {activePartition.energyMethod}
                </div>
                <h3 className="text-base sm:text-lg font-black text-white mt-0.5 flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-emerald-400 shrink-0" />
                  {String(loadedPayload?.title || loadedPayload?.modelName || loadedPayload?.fileId || 'Pareto Frontier')}
                </h3>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {paretoPartitions.length > 1 && (
                  <select
                    value={activePartition.partitionKey}
                    onChange={(e) => setSelectedPartitionKey(e.target.value)}
                    aria-label={lang === 'it' ? 'Seleziona partizione test' : 'Select test partition'}
                    className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-200 focus:outline-none focus:border-emerald-500"
                  >
                    {paretoPartitions.map(p => (
                      <option key={p.partitionKey} value={p.partitionKey}>
                        {p.executionTarget} • {p.domain} ({p.energyMethod})
                      </option>
                    ))}
                  </select>
                )}

                <div className="flex items-center gap-1 bg-slate-950 border border-slate-800 rounded-lg p-0.5 text-xs font-mono">
                  <button
                    type="button"
                    onClick={() => setParetoEnergyAxis('ecpc')}
                    className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${
                      paretoEnergyAxis === 'ecpc'
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    ECPC (J/corretta)
                  </button>
                  <button
                    type="button"
                    onClick={() => setParetoEnergyAxis('mean')}
                    className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${
                      paretoEnergyAxis === 'mean'
                        ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {lang === 'it' ? 'Energia Media (J/run)' : 'Mean Energy (J/run)'}
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setIsParetoModalOpen(false)}
                  aria-label={lang === 'it' ? 'Chiudi pop-up' : 'Close pop-up'}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="bg-slate-950 border border-slate-800 rounded-xl p-4 space-y-3">
              {renderParetoChartSvg(activePartition, true)}

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-slate-400 pt-2 border-t border-slate-800">
                <div className="flex items-center gap-4">
                  <span className="inline-flex items-center gap-1.5 text-emerald-300">
                    <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block" />
                    {lang === 'it' ? 'Frontiera di Pareto' : 'Pareto Frontier'}
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-slate-400">
                    <span className="w-2.5 h-2.5 rounded-full bg-slate-500 inline-block" />
                    {lang === 'it' ? 'Dominato' : 'Dominated'}
                  </span>
                </div>
                <span>
                  {lang === 'it' ? 'In alto a sinistra = migliore (alta accuratezza, bassa energia)' : 'Top-left = optimal (high accuracy, low energy)'}
                </span>
              </div>
            </div>

            <div className="overflow-x-auto border border-slate-800 rounded-xl">
              <table className="w-full text-left text-xs tabular-nums">
                <thead className="bg-slate-950 text-[10px] uppercase text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="px-3 py-2">{lang === 'it' ? 'Modello' : 'Model'}</th>
                    <th className="px-3 py-2">{lang === 'it' ? 'Accuratezza' : 'Accuracy'}</th>
                    <th className="px-3 py-2">{paretoEnergyAxis === 'mean' ? 'Energia Media (J)' : 'ECPC (J/corretta)'}</th>
                    <th className="px-3 py-2">{lang === 'it' ? 'Copertura' : 'Coverage'}</th>
                    <th className="px-3 py-2">Pareto</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 font-mono">
                  {activePartition.candidates.map((c) => (
                    <tr key={c.id} className="bg-slate-950/40">
                      <td className="px-3 py-2 font-sans font-bold text-white">{c.label}</td>
                      <td className="px-3 py-2 text-teal-300">{(c.accuracyScored * 100).toFixed(1)}%</td>
                      <td className="px-3 py-2 text-emerald-300 font-bold">
                        {(() => {
                          const val =
                            paretoEnergyAxis === 'mean'
                              ? (c.meanEnergyPerAttemptJ ?? c.energyPerCorrectJ)
                              : c.energyPerCorrectJ;
                          return val !== null && Number.isFinite(val)
                            ? `${val.toFixed(2)} J`
                            : 'UNAVAILABLE';
                        })()}
                      </td>
                      <td className="px-3 py-2 text-slate-300">{(c.coverage * 100).toFixed(0)}%</td>
                      <td className="px-3 py-2">
                        {c.isOnFrontier ? (
                          <span className="text-emerald-400 font-bold">FRONTIER</span>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
