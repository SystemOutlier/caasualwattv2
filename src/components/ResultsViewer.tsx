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
  X,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
  Info
} from 'lucide-react';
import {
  Language,
  OllamaServerConfig,
  SavedResultSummary,
  BenchmarkResult,
  EnergyDomain,
  ExecutionTarget,
  MaefParetoEvaluationLayer,
  RawQualityStatus
} from '../types';
import { OllamaService } from '../services/ollamaService';
import { GoogleDriveExporter, DriveExportArtifact } from './GoogleDriveExporter';
import { PhaseBreakdownPanel } from './PhaseBreakdownPanel';
import { SensorCalibrationNotice } from './SensorCalibrationNotice';
import { MudilabParetoChart } from './MudilabChartsAndDocs';
import type {
  MudilabExecutionStatus,
  MudilabRunTrace,
  MudilabScoringStatus,
  MudilabStrategyAggregate
} from '../types/mudilab';
import {
  aggregateStrategyRuns,
  percentileSorted,
  resolveMudilabExecutionStatus,
  resolveMudilabScoringStatus
} from '../services/mudilabClient';
import {
  buildStandaloneHtmlReport,
  exportCanonicalRunsToCsv,
  filterUiQualityReasons,
  getQualityDisplayDescriptor,
  resolveEnergyProvenanceDescriptor,
  mapRawStatusToUiBadge,
  normalizeRawQualityStatus,
  normalizeBridgePhaseBreakdown,
  resolveEffectiveRunQualityStatus,
  computeEcpcMetrics,
  computePartitionedParetoFrontiers,
  ParetoPartitionGroup,
  EnergyProvenanceCategory
} from '../utils/energyCalculator';

interface ResultsViewerProps {
  lang: Language;
  serverConfig: OllamaServerConfig;
}

interface NormalizedViewerRun extends BenchmarkResult {
  _executionStatus: MudilabExecutionStatus;
  _scoringStatus: MudilabScoringStatus;
  _errorReason: string | null;
  _energyDomain: EnergyDomain | null;
  _energyMethod: string | null;
  _latencyMs: number | null;
  _tps: number | null;
  _promptTokensNullable: number | null;
  _completionTokensNullable: number | null;
  _totalTokensNullable: number | null;
  _baselinePowerW: number | null;
  _baselineUncertaintyW: number | null;
  _preMedianW: number | null;
  _postMedianW: number | null;
  _postCvPct: number | null;
}

interface CandidateDetailedStats {
  totalAttempts: number | null;
  completedCount: number | null;
  partialCount: number | null;
  failedBeforeInferenceCount: number | null;
  operationalErrorRate: number | null;
  scoredCount: number | null;
  notScoredCount: number | null;
  correctCount: number | null;
  accuracyScored: number | null;
  ci95: [number, number] | null;
  meanGrossEnergyJ: number | null;
  grossMeasuredCount: number | null;
  meanIncrementalEnergyJ: number | null;
  incMeasuredCount: number | null;
  ecpcGrossJ: number | null;
  ecpcIncrementalJ: number | null;
  correctOnlyMeanGrossJ: number | null;
  correctOnlyGrossCount: number | null;
  correctOnlyMeanIncrementalJ: number | null;
  correctOnlyIncCount: number | null;
  grossJPerOutputToken: number | null;
  incrementalJPerOutputToken: number | null;
  meanTps: number | null;
  meanLatencyMs: number | null;
  medianLatencyMs: number | null;
  p95LatencyMs: number | null;
  measuredEnergyCount: number | null;
  measuredEnergyCoverage: number | null;
  rawQualityStatus: RawQualityStatus;
  qualityLabel: string;
  qualityPillClass: string;
  provenanceCategory: EnergyProvenanceCategory;
  provenanceLabel: string;
  provenancePillClass: string;
  energyDomainLabel: string;
  energyMethodLabel: string;
}

const KNOWN_ENERGY_DOMAINS = new Set<EnergyDomain>([
  'host_emi',
  'host_rapl',
  'gpu_nvml',
  'external_meter',
  'cloud_server',
  'network_nic',
  'simulated_physics',
  'cpu_package',
  'gpu_device',
  'unknown',
  'unavailable'
]);

function normalizeOptionalDomain(raw: unknown): EnergyDomain | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;
  if (KNOWN_ENERGY_DOMAINS.has(s as EnergyDomain)) return s as EnergyDomain;
  const lower = s.toLowerCase();
  if (lower.includes('cloud')) return 'cloud_server';
  if (lower.includes('gpu') || lower.includes('nvml')) return 'gpu_nvml';
  if (lower.includes('rapl')) return 'host_rapl';
  if (lower.includes('emi')) return 'host_emi';
  if (lower.includes('phys') || lower.includes('sim')) return 'simulated_physics';
  if (lower.includes('unavail')) return 'unavailable';
  return 'unknown';
}

function normalizeOptionalMethod(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;
  return s;
}

function formatDomainLabel(domain: EnergyDomain | null | undefined, lang: Language): string {
  const isIt = lang === 'it';
  if (!domain || domain === 'unknown') return isIt ? 'Sconosciuto' : 'Unknown';
  if (domain === 'unavailable') return isIt ? 'Non disponibile' : 'Unavailable';
  return domain;
}

function formatMethodLabel(method: string | null | undefined, lang: Language): string {
  const isIt = lang === 'it';
  if (!method || method === 'unspecified') return isIt ? 'Sconosciuto' : 'Unknown';
  if (method === 'unavailable') return isIt ? 'Non disponibile' : 'Unavailable';
  return method;
}

function formatJ(val: number | null | undefined, decimals = 2): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
  return `${val.toFixed(decimals)} J`;
}

function formatLatencyMsOrS(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export const ResultsViewer: React.FC<ResultsViewerProps> = ({ lang, serverConfig }) => {
  const isIt = lang === 'it';
  const [files, setFiles] = useState<SavedResultSummary[]>([]);
  const [isLoadingList, setIsLoadingList] = useState(false);
  const [selectedSummary, setSelectedSummary] = useState<SavedResultSummary | null>(null);
  const [loadedPayload, setLoadedPayload] = useState<Record<string, any> | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [paretoEnergyAxis, setParetoEnergyAxis] = useState<'ecpc' | 'ecpc_inc' | 'mean'>('ecpc');
  const [selectedPartitionKey, setSelectedPartitionKey] = useState<string>('');
  const [isParetoModalOpen, setIsParetoModalOpen] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [diagnosticsFilter, setDiagnosticsFilter] = useState<'all' | 'completed' | 'errors' | 'correct'>('all');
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
      setShowDiagnostics(false);
      setDiagnosticsFilter('all');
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
        setShowDiagnostics(false);
        setDiagnosticsFilter('all');
      } else if (file.name.endsWith('.json')) {
        const parsed = JSON.parse(text);
        setLoadedPayload({ title: file.name, ...parsed });
        setSelectedSummary(null);
        setSelectedPartitionKey('');
        setIsParetoModalOpen(false);
        setShowDiagnostics(false);
        setDiagnosticsFilter('all');
      } else {
        setUploadError('Please upload a .json or .jsonl CasualWatt result file.');
      }
    } catch {
      setUploadError('Could not parse uploaded file as valid JSON/JSONL.');
    } finally {
      e.target.value = '';
    }
  };

  const rawRuns: any[] = useMemo(() => {
    if (!loadedPayload) return [];
    if (Array.isArray(loadedPayload.runs)) return loadedPayload.runs;
    if (loadedPayload.modelName || loadedPayload.runId) return [loadedPayload];
    return [];
  }, [loadedPayload]);

  const isMudilabTracePayload = useMemo(
    () =>
      rawRuns.some(
        (r) =>
          r &&
          typeof r === 'object' &&
          typeof r.strategyId === 'string' &&
          r.energy &&
          typeof r.energy === 'object' &&
          ('toolCalls' in r || 'steps' in r)
      ),
    [rawRuns]
  );

  const runs: NormalizedViewerRun[] = useMemo(() => {
    return rawRuns.map((r: any) => {
      const energyDomain = normalizeOptionalDomain(
        r.energy_domain ??
          r.energyDomain ??
          r.energy?.domain ??
          r.grossEnergy?.domain ??
          (r.energySource === 'bridge_unavailable' || r.energySource === 'unmeasured' ? 'unavailable' : null)
      );
      const energyMethod = normalizeOptionalMethod(
        r.energy?.method ??
          r.energy_method ??
          r.grossEnergy?.method ??
          (r.energySource === 'casualwatt_bridge' ? 'casualwatt_bridge' : null)
      );

      const energyRawStat =
        typeof r.energy?.rawStatus === 'string' && r.energy.rawStatus.trim()
          ? normalizeRawQualityStatus(r.energy.rawStatus)
          : r.energySource === 'bridge_unavailable' || r.energySource === 'unmeasured'
            ? ('UNAVAILABLE' as RawQualityStatus)
            : typeof r.energyQuality === 'string' && r.energyQuality.trim() && r.energyQuality !== 'unknown'
              ? normalizeRawQualityStatus(r.energyQuality)
              : null;
      const mudilabQuality =
        energyRawStat ??
        (r.energy?.qualityBadge === 'VALID'
          ? 'VALID'
          : r.energy?.qualityBadge === 'UNCERTAIN'
            ? 'INCONCLUSIVE'
            : r.energy?.qualityBadge === 'UNAVAILABLE'
              ? 'UNAVAILABLE'
              : null);
      const rawStat = mudilabQuality ?? resolveEffectiveRunQualityStatus(r);

      const hasSteps = Array.isArray(r.steps) && r.steps.length > 0;
      const rawLatMs =
        typeof r.latency_s === 'number' && Number.isFinite(r.latency_s)
          ? r.latency_s * 1000
          : typeof r.latencyMs === 'number' && Number.isFinite(r.latencyMs)
            ? r.latencyMs
            : typeof r.totalLatencyMs === 'number' && Number.isFinite(r.totalLatencyMs)
              ? r.totalLatencyMs
              : null;

      const rawCompTok =
        typeof r.completion_tokens === 'number'
          ? r.completion_tokens
          : typeof r.completionTokens === 'number'
            ? r.completionTokens
            : typeof r.totalCompletionTokens === 'number'
              ? r.totalCompletionTokens
              : typeof r.tokens === 'number'
                ? r.tokens
                : null;
      const rawPromptTok =
        typeof r.prompt_tokens === 'number'
          ? r.prompt_tokens
          : typeof r.promptTokens === 'number'
            ? r.promptTokens
            : typeof r.totalPromptTokens === 'number'
              ? r.totalPromptTokens
              : null;
      const rawTotTok =
        typeof r.total_tokens === 'number'
          ? r.total_tokens
          : typeof r.totalTokens === 'number'
            ? r.totalTokens
            : rawCompTok !== null || rawPromptTok !== null
              ? (rawCompTok ?? 0) + (rawPromptTok ?? 0)
              : null;

      const lastStepPreview =
        Array.isArray(r.steps) && r.steps.length > 0
          ? String(r.steps[r.steps.length - 1]?.preview ?? r.steps[r.steps.length - 1]?.outputPreview ?? '')
          : '';
      const verdictOverall: boolean | null =
        typeof r.verdict?.overallCorrect === 'boolean'
          ? r.verdict.overallCorrect
          : typeof r.verdict?.overall_correct === 'boolean'
            ? r.verdict.overall_correct
            : null;
      const verdictFailureCat = r.verdict?.failureCategory ?? r.verdict?.failure_category ?? null;
      const verdictExpected =
        r.verdict?.expectedSummary ??
        (r.verdict?.expected_value !== undefined && r.verdict?.expected_value !== null
          ? String(r.verdict.expected_value)
          : r.verdict?.expected_status !== undefined && r.verdict?.expected_status !== null
            ? String(r.verdict.expected_status)
            : null);
      const verdictExtracted =
        r.verdict?.extracted_value !== undefined && r.verdict?.extracted_value !== null
          ? String(r.verdict.extracted_value)
          : r.verdict?.predicted_status !== undefined && r.verdict?.predicted_status !== null
            ? String(r.verdict.predicted_status)
            : null;

      const respText =
        r.response_text ??
        r.responseSnippet ??
        r.response ??
        r.finalAnswer ??
        (lastStepPreview || (verdictExtracted !== null ? `Extracted: ${verdictExtracted}` : ''));
      const promptTxt =
        r.promptText ??
        r.prompt_id ??
        r.prompt ??
        r.query ??
        (r.taskId
          ? `[${r.suiteType || 'ncas_gen'}] ${r.taskId}${r.variant ? ` · ${r.variant}` : ''}${r.split ? ` · ${r.split}` : ''}`
          : '');

      let executionStatus: MudilabExecutionStatus = 'COMPLETED';
      if (
        r.executionStatus === 'COMPLETED' ||
        r.executionStatus === 'FAILED_BEFORE_INFERENCE' ||
        r.executionStatus === 'PARTIAL'
      ) {
        executionStatus = r.executionStatus;
      } else if (r.evaluation?.executionStatus === 'operational_failure') {
        executionStatus = 'FAILED_BEFORE_INFERENCE';
      } else if (typeof r.strategyId === 'string' && r.energy) {
        executionStatus = resolveMudilabExecutionStatus(r as MudilabRunTrace);
      } else {
        const isRuntimeErr =
          String(r.runId || r.id || '').startsWith('mudi_err_') ||
          String(respText).startsWith('Runtime error:') ||
          verdictFailureCat === 'tool_runtime_error' ||
          r.status === 'error' ||
          Boolean(r.error);
        if (
          isRuntimeErr &&
          !hasSteps &&
          (rawLatMs === null || rawLatMs <= 0) &&
          (rawCompTok === null || rawCompTok <= 0) &&
          (energyDomain === 'unavailable' || rawStat === 'UNAVAILABLE')
        ) {
          executionStatus = 'FAILED_BEFORE_INFERENCE';
        } else if (hasSteps && r.steps.some((s: any) => s?.doneReason === 'length')) {
          executionStatus = 'PARTIAL';
        }
      }

      let scoringStatus: MudilabScoringStatus = 'NOT_SCORED';
      if (r.scoringStatus === 'SCORED' || r.scoringStatus === 'NOT_SCORED') {
        scoringStatus = r.scoringStatus;
      } else if (executionStatus === 'FAILED_BEFORE_INFERENCE') {
        scoringStatus = 'NOT_SCORED';
      } else if (verdictOverall !== null) {
        scoringStatus = 'SCORED';
      } else if (
        r.evaluation &&
        (r.evaluation.correctnessVerdict === 'correct' ||
          r.evaluation.correctnessVerdict === 'incorrect' ||
          typeof r.evaluation.isCorrect === 'boolean')
      ) {
        scoringStatus = 'SCORED';
      } else if (typeof r.auto_correct === 'boolean') {
        scoringStatus = 'SCORED';
      }

      const rawGross =
        r.gross_energy_j ?? r.totalJoules ?? r.grossEnergy?.joules ?? r.energy?.grossJ ?? r.energyJoules ?? null;
      const rawInc =
        r.net_or_modelled_energy_j ??
        r.incrementalJoules ??
        r.energy?.incrementalJ ??
        r.incrementalEnergyJoules ??
        null;
      const isPlaceholderZeroUnavailable =
        rawGross === 0 && (energyDomain === 'unavailable' || rawStat === 'UNAVAILABLE');
      const gross: number | null =
        executionStatus === 'FAILED_BEFORE_INFERENCE' || isPlaceholderZeroUnavailable
          ? null
          : typeof rawGross === 'number' && Number.isFinite(rawGross)
            ? rawGross
            : null;
      const inc: number | null =
        executionStatus === 'FAILED_BEFORE_INFERENCE' ||
        (rawInc === 0 && isPlaceholderZeroUnavailable)
          ? null
          : typeof rawInc === 'number' && Number.isFinite(rawInc)
            ? rawInc
            : null;

      const latencyMs: number | null =
        executionStatus === 'FAILED_BEFORE_INFERENCE' || rawLatMs === null || rawLatMs <= 0
          ? null
          : rawLatMs;
      const latS = latencyMs !== null ? latencyMs / 1000 : null;

      const compTokNullable = executionStatus === 'FAILED_BEFORE_INFERENCE' ? null : rawCompTok;
      const promptTokNullable = executionStatus === 'FAILED_BEFORE_INFERENCE' ? null : rawPromptTok;
      const totTokNullable = executionStatus === 'FAILED_BEFORE_INFERENCE' ? null : rawTotTok;

      const explicitTps =
        typeof r.tokensPerSecond === 'number' && Number.isFinite(r.tokensPerSecond) && r.tokensPerSecond > 0
          ? r.tokensPerSecond
          : null;
      const tps: number | null =
        executionStatus === 'FAILED_BEFORE_INFERENCE'
          ? null
          : explicitTps ??
            (latS !== null && latS > 0 && compTokNullable !== null && compTokNullable > 0
              ? Number((compTokNullable / latS).toFixed(2))
              : latS !== null && latS > 0 && totTokNullable !== null && totTokNullable > 0
                ? Number((totTokNullable / latS).toFixed(2))
                : null);

      const errorReason =
        r.errorReason ??
        r.error ??
        (executionStatus === 'FAILED_BEFORE_INFERENCE'
          ? String(respText || r.verdict?.notes?.[0] || 'Operational failure before inference')
          : null);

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

      const mudilabEvaluation =
        scoringStatus === 'SCORED' && verdictOverall !== null
          ? {
              executionStatus: 'completed' as const,
              isCorrect: Boolean(verdictOverall),
              correctnessVerdict: (verdictOverall ? 'correct' : 'incorrect') as 'correct' | 'incorrect',
              complianceStatus: 'pass' as const,
              note: [
                r.taskId ? `[${r.taskId}]` : null,
                verdictFailureCat && verdictFailureCat !== 'none' ? String(verdictFailureCat) : null,
                verdictExpected !== null ? `expected=${verdictExpected}` : null,
                verdictExtracted !== null ? `got=${verdictExtracted}` : null
              ]
                .filter(Boolean)
                .join(' · ')
            }
          : executionStatus === 'FAILED_BEFORE_INFERENCE'
            ? {
                executionStatus: 'operational_failure' as const,
                isCorrect: null,
                correctnessVerdict: 'not_applicable' as const,
                complianceStatus: 'not_evaluated' as const,
                note: errorReason || 'failed_before_inference'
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
      const postCvPct =
        typeof r.baseline_post_cv_pct === 'number'
          ? r.baseline_post_cv_pct
          : typeof r.energy?.postCvPercent === 'number'
            ? r.energy.postCvPercent
            : null;
      const snrVal = typeof r.energy?.snr === 'number' ? r.energy.snr : null;

      const derivedProv = resolveEnergyProvenanceDescriptor(
        { domain: energyDomain, method: energyMethod, isSimulated: r.isSimulated },
        'en',
        rawStat
      );
      const derivedEstimandKind =
        derivedProv.category === 'hardware_measurement'
          ? ('measured' as const)
          : derivedProv.category === 'cloud_estimate' ||
              derivedProv.category === 'analytical_model' ||
              derivedProv.category === 'simulation'
            ? ('modelled' as const)
            : ('unknown' as const);

      return {
        ...r,
        id: r.id || r.runId || `run_${Math.random().toString(36).substring(2, 9)}`,
        modelName: model,
        modelTag: model,
        sourceMode: r.sourceMode || r.target_type || r.executionTarget || 'unknown',
        totalDurationMs: latencyMs ?? (undefined as unknown as number),
        totalJoules: gross,
        grossEnergy:
          r.grossEnergy ||
          (gross !== null || energyDomain !== null || energyMethod !== null
            ? {
                kind: derivedEstimandKind,
                joules: gross,
                uncertaintyJ: null,
                status: rawStat,
                method: energyMethod ?? (rawStat === 'UNAVAILABLE' ? 'unavailable' : 'unknown'),
                domain: (energyDomain ?? 'unknown') as EnergyDomain
              }
            : undefined),
        incrementalJoules: inc,
        completionTokens: compTokNullable ?? 0,
        promptTokens: promptTokNullable ?? 0,
        totalTokens: totTokNullable ?? 0,
        tokensPerSecond: tps ?? 0,
        joulesPerTotalToken:
          totTokNullable !== null && totTokNullable > 0 && gross !== null ? gross / totTokNullable : undefined,
        joulesPerOutputToken:
          compTokNullable !== null && compTokNullable > 0 && gross !== null ? gross / compTokNullable : undefined,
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
              }),
        _executionStatus: executionStatus,
        _scoringStatus: scoringStatus,
        _errorReason: errorReason,
        _energyDomain: energyDomain,
        _energyMethod: energyMethod,
        _latencyMs: latencyMs,
        _tps: tps,
        _promptTokensNullable: promptTokNullable,
        _completionTokensNullable: compTokNullable,
        _totalTokensNullable: totTokNullable,
        _baselinePowerW:
          typeof r.energy?.baselinePowerW === 'number'
            ? r.energy.baselinePowerW
            : typeof r.baselineEvidence?.baselineWatts === 'number'
              ? r.baselineEvidence.baselineWatts
              : null,
        _baselineUncertaintyW:
          typeof r.energy?.baselineUncertaintyW === 'number'
            ? r.energy.baselineUncertaintyW
            : typeof r.baselineEvidence?.uncertaintyWatts === 'number'
              ? r.baselineEvidence.uncertaintyWatts
              : null,
        _preMedianW: typeof r.energy?.preMedianW === 'number' ? r.energy.preMedianW : null,
        _postMedianW: typeof r.energy?.postMedianW === 'number' ? r.energy.postMedianW : null,
        _postCvPct: postCvPct
      };
    });
  }, [rawRuns]);

  const candidates: Array<Record<string, any>> = loadedPayload && Array.isArray(loadedPayload.candidates)
    ? loadedPayload.candidates
    : [];

  const mudilabAggregates: MudilabStrategyAggregate[] = useMemo(() => {
    if (!loadedPayload) return [];
    if (isMudilabTracePayload) {
      return aggregateStrategyRuns(rawRuns as MudilabRunTrace[]);
    }
    const rawList = Array.isArray(loadedPayload.aggregates)
      ? loadedPayload.aggregates
      : Array.isArray(loadedPayload.summary)
        ? loadedPayload.summary
        : [];
    return rawList.filter(
      (item: any): item is MudilabStrategyAggregate =>
        Boolean(item && typeof item === 'object' && typeof item.strategyId === 'string' && typeof item.accuracy === 'number')
    );
  }, [loadedPayload, isMudilabTracePayload, rawRuns]);

  const { paretoPartitions, candidateStatsMap } = useMemo(() => {
    const statsMap = new Map<string, CandidateDetailedStats>();

    const buildStatsFromRuns = (
      matchRuns: NormalizedViewerRun[],
      domain: EnergyDomain | null,
      method: string | null,
      fallbackQuality?: RawQualityStatus,
      overrides?: Partial<CandidateDetailedStats>
    ): CandidateDetailedStats => {
      const totalAttempts = overrides?.totalAttempts ?? (matchRuns.length > 0 ? matchRuns.length : null);
      const completedCount =
        overrides?.completedCount ??
        (matchRuns.length > 0 ? matchRuns.filter((r) => r._executionStatus === 'COMPLETED').length : null);
      const partialCount =
        overrides?.partialCount ??
        (matchRuns.length > 0 ? matchRuns.filter((r) => r._executionStatus === 'PARTIAL').length : null);
      const failedBeforeInferenceCount =
        overrides?.failedBeforeInferenceCount ??
        (matchRuns.length > 0
          ? matchRuns.filter((r) => r._executionStatus === 'FAILED_BEFORE_INFERENCE').length
          : null);
      const operationalErrorRate =
        overrides?.operationalErrorRate ??
        (totalAttempts !== null && totalAttempts > 0 && failedBeforeInferenceCount !== null
          ? failedBeforeInferenceCount / totalAttempts
          : null);

      const scoredRuns = matchRuns.filter((r) => r._scoringStatus === 'SCORED');
      const scoredCount =
        overrides?.scoredCount ?? (matchRuns.length > 0 ? scoredRuns.length : null);
      const notScoredCount =
        overrides?.notScoredCount ??
        (totalAttempts !== null && scoredCount !== null ? Math.max(0, totalAttempts - scoredCount) : null);
      const correctRuns = scoredRuns.filter(
        (r) => r.evaluation?.correctnessVerdict === 'correct' || r.evaluation?.isCorrect === true
      );
      const correctCount =
        overrides?.correctCount ?? (matchRuns.length > 0 ? correctRuns.length : null);
      const accuracyScored =
        overrides?.accuracyScored !== undefined
          ? overrides.accuracyScored
          : scoredCount !== null && scoredCount > 0 && correctCount !== null
            ? correctCount / scoredCount
            : null;

      const grossRuns = matchRuns.filter(
        (r) =>
          r._executionStatus !== 'FAILED_BEFORE_INFERENCE' &&
          typeof r.totalJoules === 'number' &&
          Number.isFinite(r.totalJoules) &&
          r.totalJoules >= 0
      );
      const incRuns = matchRuns.filter(
        (r) =>
          r._executionStatus !== 'FAILED_BEFORE_INFERENCE' &&
          typeof r.incrementalJoules === 'number' &&
          Number.isFinite(r.incrementalJoules)
      );
      const usableEnergyRuns = matchRuns.filter(
        (r) =>
          r._executionStatus !== 'FAILED_BEFORE_INFERENCE' &&
          ((typeof r.totalJoules === 'number' && Number.isFinite(r.totalJoules) && r.totalJoules >= 0) ||
            (typeof r.incrementalJoules === 'number' && Number.isFinite(r.incrementalJoules)))
      );

      const grossMeasuredCount = overrides?.grossMeasuredCount ?? (matchRuns.length > 0 ? grossRuns.length : null);
      const incMeasuredCount = overrides?.incMeasuredCount ?? (matchRuns.length > 0 ? incRuns.length : null);
      const measuredEnergyCount =
        overrides?.measuredEnergyCount ?? (matchRuns.length > 0 ? usableEnergyRuns.length : null);
      const measuredEnergyCoverage =
        overrides?.measuredEnergyCoverage !== undefined
          ? overrides.measuredEnergyCoverage
          : totalAttempts !== null && totalAttempts > 0 && measuredEnergyCount !== null
            ? measuredEnergyCount / totalAttempts
            : null;

      const grossSum = grossRuns.reduce((a, r) => a + (r.totalJoules as number), 0);
      const incSum = incRuns.reduce((a, r) => a + (r.incrementalJoules as number), 0);

      const meanGrossEnergyJ =
        overrides?.meanGrossEnergyJ !== undefined
          ? overrides.meanGrossEnergyJ
          : grossRuns.length > 0
            ? Number((grossSum / grossRuns.length).toFixed(2))
            : null;
      const meanIncrementalEnergyJ =
        overrides?.meanIncrementalEnergyJ !== undefined
          ? overrides.meanIncrementalEnergyJ
          : incRuns.length > 0
            ? Number((incSum / incRuns.length).toFixed(2))
            : null;

      const grossCorrectRuns = correctRuns.filter(
        (r) => typeof r.totalJoules === 'number' && Number.isFinite(r.totalJoules) && r.totalJoules >= 0
      );
      const incCorrectRuns = correctRuns.filter(
        (r) => typeof r.incrementalJoules === 'number' && Number.isFinite(r.incrementalJoules)
      );

      const ecpcGrossJ =
        overrides?.ecpcGrossJ !== undefined
          ? overrides.ecpcGrossJ
          : grossCorrectRuns.length > 0 && grossRuns.length > 0
            ? Number((grossSum / grossCorrectRuns.length).toFixed(2))
            : null;
      const ecpcIncrementalJ =
        overrides?.ecpcIncrementalJ !== undefined
          ? overrides.ecpcIncrementalJ
          : incCorrectRuns.length > 0 && incRuns.length > 0
            ? Number((incSum / incCorrectRuns.length).toFixed(2))
            : null;

      const correctOnlyGrossCount = overrides?.correctOnlyGrossCount ?? (matchRuns.length > 0 ? grossCorrectRuns.length : null);
      const correctOnlyMeanGrossJ =
        overrides?.correctOnlyMeanGrossJ !== undefined
          ? overrides.correctOnlyMeanGrossJ
          : grossCorrectRuns.length > 0
            ? Number((grossCorrectRuns.reduce((a, r) => a + (r.totalJoules as number), 0) / grossCorrectRuns.length).toFixed(2))
            : null;
      const correctOnlyIncCount = overrides?.correctOnlyIncCount ?? (matchRuns.length > 0 ? incCorrectRuns.length : null);
      const correctOnlyMeanIncrementalJ =
        overrides?.correctOnlyMeanIncrementalJ !== undefined
          ? overrides.correctOnlyMeanIncrementalJ
          : incCorrectRuns.length > 0
            ? Number((incCorrectRuns.reduce((a, r) => a + (r.incrementalJoules as number), 0) / incCorrectRuns.length).toFixed(2))
            : null;

      const grossCorrOutTok = grossCorrectRuns.reduce((a, r) => a + Math.max(0, r._completionTokensNullable ?? 0), 0);
      const grossJPerOutputToken =
        overrides?.grossJPerOutputToken !== undefined
          ? overrides.grossJPerOutputToken
          : grossCorrectRuns.length > 0 && grossCorrOutTok > 0
            ? Number((grossCorrectRuns.reduce((a, r) => a + (r.totalJoules as number), 0) / grossCorrOutTok).toFixed(4))
            : null;

      const incCorrOutTok = incCorrectRuns.reduce((a, r) => a + Math.max(0, r._completionTokensNullable ?? 0), 0);
      const incrementalJPerOutputToken =
        overrides?.incrementalJPerOutputToken !== undefined
          ? overrides.incrementalJPerOutputToken
          : incCorrectRuns.length > 0 && incCorrOutTok > 0
            ? Number((incCorrectRuns.reduce((a, r) => a + (r.incrementalJoules as number), 0) / incCorrOutTok).toFixed(4))
            : null;

      const tpsValues = matchRuns
        .map((r) => r._tps)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
      const meanTps =
        overrides?.meanTps !== undefined
          ? overrides.meanTps
          : tpsValues.length > 0
            ? Number((tpsValues.reduce((a, b) => a + b, 0) / tpsValues.length).toFixed(1))
            : null;

      const latVals = matchRuns
        .map((r) => r._latencyMs)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0)
        .sort((a, b) => a - b);
      const meanLatencyMs =
        overrides?.meanLatencyMs !== undefined
          ? overrides.meanLatencyMs
          : latVals.length > 0
            ? Math.round(latVals.reduce((a, b) => a + b, 0) / latVals.length)
            : null;
      const medianLatencyMs =
        overrides?.medianLatencyMs !== undefined
          ? overrides.medianLatencyMs
          : percentileSorted(latVals, 0.5);
      const p95LatencyMs =
        overrides?.p95LatencyMs !== undefined
          ? overrides.p95LatencyMs
          : percentileSorted(latVals, 0.95);

      // Resolve aggregate energy quality status honestly (no fake VALID when unavailable)
      const activeRuns = matchRuns.filter((r) => r._executionStatus !== 'FAILED_BEFORE_INFERENCE');
      const runStatuses = activeRuns.map((r) => normalizeRawQualityStatus(r.rawStatus || r.qualityStatus));
      let rawQualityStatus: RawQualityStatus = fallbackQuality ?? 'UNAVAILABLE';
      if (runStatuses.length > 0) {
        if (runStatuses.every((s) => s === 'VALID')) rawQualityStatus = 'VALID';
        else if (runStatuses.some((s) => s === 'VALID')) rawQualityStatus = 'QUALIFIED';
        else if (runStatuses.some((s) => s === 'QUALIFIED')) rawQualityStatus = 'QUALIFIED';
        else if (runStatuses.some((s) => s === 'INCONCLUSIVE')) rawQualityStatus = 'INCONCLUSIVE';
        else if (runStatuses.some((s) => s === 'INVALID')) rawQualityStatus = 'INVALID';
        else rawQualityStatus = 'UNAVAILABLE';
      } else if (matchRuns.length > 0 && activeRuns.length === 0) {
        rawQualityStatus = 'UNAVAILABLE';
      }

      const anySim = matchRuns.some((r) => r.isSimulated);
      const qDesc = getQualityDisplayDescriptor(rawQualityStatus, lang, {
        domain: domain ?? undefined,
        method: method ?? undefined,
        isSimulated: anySim
      });
      const pDesc = resolveEnergyProvenanceDescriptor(
        { domain: domain ?? undefined, method: method ?? undefined, isSimulated: anySim },
        lang,
        rawQualityStatus
      );

      let computedCi95: [number, number] | null = null;
      if (overrides?.ci95 !== undefined) {
        computedCi95 = overrides.ci95;
      } else if (scoredCount !== null && scoredCount > 0 && correctCount !== null) {
        const z = 1.959963984540054;
        const p = correctCount / scoredCount;
        const denom = 1 + (z * z) / scoredCount;
        const center = (p + (z * z) / (2 * scoredCount)) / denom;
        const margin = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * scoredCount)) / scoredCount)) / denom;
        computedCi95 = [Math.max(0, center - margin), Math.min(1, center + margin)];
      }

      return {
        totalAttempts,
        completedCount,
        partialCount,
        failedBeforeInferenceCount,
        operationalErrorRate,
        scoredCount,
        notScoredCount,
        correctCount,
        accuracyScored,
        ci95: computedCi95,
        meanGrossEnergyJ,
        grossMeasuredCount,
        meanIncrementalEnergyJ,
        incMeasuredCount,
        ecpcGrossJ,
        ecpcIncrementalJ,
        correctOnlyMeanGrossJ,
        correctOnlyGrossCount,
        correctOnlyMeanIncrementalJ,
        correctOnlyIncCount,
        grossJPerOutputToken,
        incrementalJPerOutputToken,
        meanTps,
        meanLatencyMs,
        medianLatencyMs,
        p95LatencyMs,
        measuredEnergyCount,
        measuredEnergyCoverage,
        rawQualityStatus,
        qualityLabel: qDesc.qualityLabel,
        qualityPillClass: qDesc.pillClass,
        provenanceCategory: pDesc.category,
        provenanceLabel: pDesc.label,
        provenancePillClass: pDesc.pillClass,
        energyDomainLabel: formatDomainLabel(domain, lang),
        energyMethodLabel: formatMethodLabel(method, lang)
      };
    };

    const runsByLabel = new Map<string, NormalizedViewerRun[]>();
    for (const r of runs) {
      const lbl = r.modelName || r.modelTag || '';
      if (!lbl) continue;
      const list = runsByLabel.get(lbl) || [];
      list.push(r);
      runsByLabel.set(lbl, list);
    }

    const pickParetoValue = (ecpcGross: number | null, ecpcInc: number | null, meanGross: number | null, meanInc: number | null) => {
      if (paretoEnergyAxis === 'mean') return meanGross ?? meanInc;
      if (paretoEnergyAxis === 'ecpc_inc') return ecpcInc !== null && ecpcInc > 0 ? ecpcInc : null;
      return ecpcGross;
    };

    // 1. Recomputed / loaded MUDILab aggregates (authoritative when MUDILab traces exist)
    if (mudilabAggregates.length > 0) {
      const normalized = mudilabAggregates.map((a) => {
        const id = a.groupKey;
        const label = `${a.model} · ${a.strategyId}`;
        const matchRuns = runsByLabel.get(label) || [];
        const executionTarget: ExecutionTarget = a.executionTarget === 'cloud_model' ? 'cloud_model' : 'local_ollama';
        const domain = normalizeOptionalDomain(a.energyDomain) ?? 'unknown';
        const method =
          matchRuns.map((r) => r._energyMethod).find((m) => m && m !== 'unavailable') ?? null;

        const accScored =
          typeof a.accuracyScored === 'number'
            ? a.accuracyScored
            : a.scoredCount === 0
              ? null
              : typeof a.accuracy === 'number'
                ? a.accuracy
                : null;

        const stats = buildStatsFromRuns(matchRuns, domain, method, undefined, {
          totalAttempts: a.totalAttempts ?? a.n,
          completedCount: a.completedCount,
          partialCount: a.partialCount,
          failedBeforeInferenceCount: a.failedBeforeInferenceCount,
          operationalErrorRate: a.operationalErrorRate,
          scoredCount: a.scoredCount,
          notScoredCount: a.notScoredCount,
          correctCount: a.correct,
          accuracyScored: accScored,
          ci95: Array.isArray(a.ci95) && a.ci95.length === 2 ? a.ci95 : null,
          meanGrossEnergyJ: a.meanEnergyJ !== null && a.meanEnergyJ !== undefined ? Number(a.meanEnergyJ.toFixed(2)) : null,
          meanIncrementalEnergyJ:
            a.meanIncrementalEnergyJ !== null && a.meanIncrementalEnergyJ !== undefined
              ? Number(a.meanIncrementalEnergyJ.toFixed(2))
              : undefined,
          ecpcGrossJ: a.ecpcJ !== null && a.ecpcJ !== undefined ? Number(a.ecpcJ.toFixed(2)) : null,
          ecpcIncrementalJ:
            a.ecpcIncrementalJ !== null && a.ecpcIncrementalJ !== undefined
              ? Number(a.ecpcIncrementalJ.toFixed(2))
              : undefined,
          correctOnlyMeanGrossJ:
            a.correctOnlyMeanGrossJ !== null && a.correctOnlyMeanGrossJ !== undefined
              ? Number(a.correctOnlyMeanGrossJ.toFixed(2))
              : undefined,
          correctOnlyMeanIncrementalJ:
            a.correctOnlyMeanIncrementalJ !== null && a.correctOnlyMeanIncrementalJ !== undefined
              ? Number(a.correctOnlyMeanIncrementalJ.toFixed(2))
              : undefined,
          grossJPerOutputToken:
            a.grossJPerOutputToken !== null && a.grossJPerOutputToken !== undefined
              ? Number(a.grossJPerOutputToken.toFixed(4))
              : undefined,
          incrementalJPerOutputToken:
            a.incrementalJPerOutputToken !== null && a.incrementalJPerOutputToken !== undefined
              ? Number(a.incrementalJPerOutputToken.toFixed(4))
              : undefined,
          measuredEnergyCount: a.measuredEnergyCount,
          measuredEnergyCoverage: a.measuredEnergyCoverage,
          meanLatencyMs: a.meanLatencyMs !== null && a.meanLatencyMs !== undefined ? Math.round(a.meanLatencyMs) : undefined,
          medianLatencyMs: a.medianLatencyMs !== null && a.medianLatencyMs !== undefined ? Math.round(a.medianLatencyMs) : undefined,
          p95LatencyMs: a.p95LatencyMs !== null && a.p95LatencyMs !== undefined ? Math.round(a.p95LatencyMs) : undefined
        });

        statsMap.set(id, stats);

        return {
          id,
          label,
          executionTarget,
          datasetId: String(loadedPayload?.suiteTitle || loadedPayload?.suiteName || loadedPayload?.title || 'mudilab-report'),
          datasetRevision: '1.0.0',
          split: 'suite',
          scorerId: 'mudilab-oracle',
          scorerVersion: '2.1.1',
          energyMethod: method || 'unspecified',
          evaluationLayer: 'L2_deterministic' as MaefParetoEvaluationLayer,
          judgeCalibrationStatus: null,
          accuracyScored: stats.accuracyScored,
          coverage: stats.measuredEnergyCoverage,
          energyPerCorrectJ: pickParetoValue(
            stats.ecpcGrossJ,
            stats.ecpcIncrementalJ,
            stats.meanGrossEnergyJ,
            stats.meanIncrementalEnergyJ
          ),
          ecpcGrossJ: stats.ecpcGrossJ,
          ecpcIncrementalJ: stats.ecpcIncrementalJ,
          energyPerOutputTokenCorrectResponsesJ: stats.grossJPerOutputToken,
          grossJPerOutputToken: stats.grossJPerOutputToken,
          incrementalJPerOutputToken: stats.incrementalJPerOutputToken,
          meanEnergyPerAttemptJ: stats.meanGrossEnergyJ,
          ci95Accuracy: stats.ci95,
          domain
        };
      });

      return {
        paretoPartitions: computePartitionedParetoFrontiers(normalized),
        candidateStatsMap: statsMap
      };
    }

    // 2. Non-MUDILab candidates payload (`ComparisonExperimentReport` / `BatchSuite` / generic exports)
    if (candidates.length > 0) {
      const normalized = candidates.map((c, idx) => {
        const id = String(c.id || `cand-${idx}`);
        const label = String(c.label || c.modelName || c.id || `Candidate ${idx + 1}`);
        const matchRuns = runsByLabel.get(label) || [];

        const domain =
          normalizeOptionalDomain(c.domain ?? c.energyDomain ?? c.energy_domain) ?? 'unknown';
        const executionTarget: ExecutionTarget =
          c.executionTarget === 'cloud_model' || (c.executionTarget !== 'local_ollama' && domain === 'cloud_server')
            ? 'cloud_model'
            : 'local_ollama';
        const method =
          normalizeOptionalMethod(c.energyMethod) ??
          matchRuns.map((r) => r._energyMethod).find((m) => m && m !== 'unavailable') ??
          null;

        const rawAcc =
          c.accuracyScored === null
            ? null
            : typeof c.accuracyScored === 'number'
              ? c.accuracyScored
              : typeof c.accuracy === 'number'
                ? (c.accuracy > 1 ? c.accuracy / 100 : c.accuracy)
                : typeof c.accuracyPct === 'number'
                  ? c.accuracyPct / 100
                  : typeof c.accuracy_percent === 'number'
                    ? c.accuracy_percent / 100
                    : null;

        const explicitScoredCount = typeof c.scoredCount === 'number' ? c.scoredCount : null;
        const accScored =
          explicitScoredCount === 0
            ? null
            : rawAcc !== null && Number.isFinite(rawAcc)
              ? Math.max(0, Math.min(1, rawAcc))
              : null;

        const explicitCi =
          Array.isArray(c.ci95Accuracy) && c.ci95Accuracy.length === 2
            ? ([Number(c.ci95Accuracy[0]), Number(c.ci95Accuracy[1])] as [number, number])
            : null;
        const ciIsPlaceholderZero =
          explicitCi !== null && explicitCi[0] === 0 && explicitCi[1] === 0 && (explicitScoredCount === 0 || accScored === null);

        const rawCov = typeof c.coverage === 'number' && Number.isFinite(c.coverage) ? c.coverage : null;

        const meanGross =
          typeof c.meanEnergyPerAttemptJ === 'number'
            ? c.meanEnergyPerAttemptJ
            : typeof c.meanGrossEnergyJ === 'number'
              ? c.meanGrossEnergyJ
              : typeof c.meanEnergyJ === 'number'
                ? c.meanEnergyJ
                : undefined;

        const ecpcGross =
          typeof c.ecpcGrossJ === 'number'
            ? c.ecpcGrossJ
            : typeof c.energyPerCorrectJ === 'number'
              ? c.energyPerCorrectJ
              : undefined;

        const candRawQual = c.rawStatus ? normalizeRawQualityStatus(c.rawStatus) : undefined;
        const stats = buildStatsFromRuns(matchRuns, domain, method, candRawQual, {
          totalAttempts: typeof c.totalAttempts === 'number' ? c.totalAttempts : undefined,
          completedCount: typeof c.completedCount === 'number' ? c.completedCount : undefined,
          failedBeforeInferenceCount: typeof c.failedBeforeInferenceCount === 'number' ? c.failedBeforeInferenceCount : undefined,
          scoredCount: explicitScoredCount ?? undefined,
          correctCount: typeof c.correctCount === 'number' ? c.correctCount : undefined,
          accuracyScored: accScored,
          ci95: ciIsPlaceholderZero ? null : explicitCi,
          meanGrossEnergyJ: meanGross,
          meanIncrementalEnergyJ: typeof c.meanIncrementalEnergyJ === 'number' ? c.meanIncrementalEnergyJ : undefined,
          ecpcGrossJ: ecpcGross,
          ecpcIncrementalJ: typeof c.ecpcIncrementalJ === 'number' ? c.ecpcIncrementalJ : undefined,
          correctOnlyMeanGrossJ: typeof c.correctOnlyMeanGrossJ === 'number' ? c.correctOnlyMeanGrossJ : undefined,
          correctOnlyMeanIncrementalJ: typeof c.correctOnlyMeanIncrementalJ === 'number' ? c.correctOnlyMeanIncrementalJ : undefined,
          grossJPerOutputToken:
            typeof c.grossJPerOutputToken === 'number'
              ? c.grossJPerOutputToken
              : typeof c.energyPerOutputTokenCorrectResponsesJ === 'number'
                ? c.energyPerOutputTokenCorrectResponsesJ
                : undefined,
          incrementalJPerOutputToken: typeof c.incrementalJPerOutputToken === 'number' ? c.incrementalJPerOutputToken : undefined,
          meanTps: typeof c.meanTokensPerSec === 'number' ? c.meanTokensPerSec : undefined,
          meanLatencyMs: typeof c.meanLatencyMs === 'number' ? c.meanLatencyMs : undefined,
          medianLatencyMs: typeof c.medianLatencyMs === 'number' ? c.medianLatencyMs : undefined,
          p95LatencyMs: typeof c.p95LatencyMs === 'number' ? c.p95LatencyMs : undefined,
          measuredEnergyCoverage: rawCov ?? undefined
        });

        statsMap.set(id, stats);

        return {
          id,
          label,
          executionTarget,
          datasetId: String(c.datasetId || loadedPayload?.suiteName || loadedPayload?.suiteTitle || loadedPayload?.title || 'loaded-report'),
          datasetRevision: String(c.datasetRevision || '1.0.0'),
          split: String(c.split || 'suite'),
          scorerId: String(c.scorerId || 'deterministic-schema-suite'),
          scorerVersion: String(c.scorerVersion || '1.0.0'),
          energyMethod: method || 'unspecified',
          evaluationLayer: (c.evaluationLayer || 'L2_deterministic') as MaefParetoEvaluationLayer,
          judgeCalibrationStatus: c.judgeCalibrationStatus ?? null,
          accuracyScored: stats.accuracyScored,
          coverage: stats.measuredEnergyCoverage ?? rawCov,
          energyPerCorrectJ: pickParetoValue(
            stats.ecpcGrossJ,
            stats.ecpcIncrementalJ,
            stats.meanGrossEnergyJ,
            stats.meanIncrementalEnergyJ
          ),
          ecpcGrossJ: stats.ecpcGrossJ,
          ecpcIncrementalJ: stats.ecpcIncrementalJ,
          energyPerOutputTokenCorrectResponsesJ: stats.grossJPerOutputToken,
          grossJPerOutputToken: stats.grossJPerOutputToken,
          incrementalJPerOutputToken: stats.incrementalJPerOutputToken,
          meanEnergyPerAttemptJ: stats.meanGrossEnergyJ,
          ci95Accuracy: stats.ci95,
          domain
        };
      });

      return {
        paretoPartitions: computePartitionedParetoFrontiers(normalized),
        candidateStatsMap: statsMap
      };
    }

    // 3. Support thesis_benchmark_*_report_*.json (`pareto_by_partition`)
    if (loadedPayload && Array.isArray(loadedPayload.pareto_by_partition) && loadedPayload.pareto_by_partition.length > 0) {
      const reportCandidates: any[] = [];
      for (const part of loadedPayload.pareto_by_partition) {
        if (!part || !Array.isArray(part.candidates)) continue;
        const partDomain = normalizeOptionalDomain(part.energy_domain) ?? 'unknown';
        const partMethod = normalizeOptionalMethod(part.energy_method);
        const envLabel = String(part.environment_label || part.environment_profile || loadedPayload.title || 'thesis-report');
        for (const c of part.candidates) {
          const cid = String(`${part.partition_id || partDomain}::${c.target_id || c.model_name}`);
          const acc = typeof c.accuracy_percent === 'number' ? Math.max(0, Math.min(1, c.accuracy_percent / 100)) : null;
          const ecpcVal = typeof c.ecpc_verifiable_j === 'number' ? c.ecpc_verifiable_j : null;
          const meanNetVal = typeof c.net_or_modelled_energy_mean_j === 'number' ? c.net_or_modelled_energy_mean_j : null;
          const execTarget: ExecutionTarget =
            partDomain === 'cloud_server' || String(c.target_id || '').includes('cloud')
              ? 'cloud_model'
              : 'local_ollama';
          const ci95: [number, number] | null =
            typeof c.wilson_ci_low_pct === 'number' && typeof c.wilson_ci_high_pct === 'number'
              ? [c.wilson_ci_low_pct / 100, c.wilson_ci_high_pct / 100]
              : null;

          const stats = buildStatsFromRuns([], partDomain, partMethod, undefined, {
            accuracyScored: acc,
            ci95,
            ecpcGrossJ: ecpcVal,
            meanIncrementalEnergyJ: meanNetVal,
            ecpcIncrementalJ: meanNetVal,
            meanGrossEnergyJ: null,
            measuredEnergyCoverage: typeof c.coverage === 'number' ? c.coverage : null
          });
          statsMap.set(cid, stats);

          reportCandidates.push({
            id: cid,
            label: String(c.model_name || c.target_id || cid),
            executionTarget: execTarget,
            datasetId: envLabel,
            datasetRevision: String(loadedPayload.schema_version || '1.0.0'),
            split: String(part.baseline_protocol || 'suite'),
            scorerId: 'deterministic-schema-suite',
            scorerVersion: '1.0.0',
            energyMethod: partMethod || 'unspecified',
            evaluationLayer: 'L2_deterministic' as MaefParetoEvaluationLayer,
            judgeCalibrationStatus: null,
            accuracyScored: acc,
            coverage: typeof c.coverage === 'number' ? c.coverage : null,
            energyPerCorrectJ: pickParetoValue(ecpcVal, meanNetVal, null, meanNetVal),
            ecpcGrossJ: ecpcVal,
            ecpcIncrementalJ: meanNetVal,
            energyPerOutputTokenCorrectResponsesJ: null,
            meanEnergyPerAttemptJ: null,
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

    // 4. Support thesis_benchmark `summary` with `target_id`
    if (loadedPayload && Array.isArray(loadedPayload.summary) && loadedPayload.summary.length > 0 && loadedPayload.summary[0]?.target_id) {
      const normalized = loadedPayload.summary.map((s: any, idx: number) => {
        const id = String(s.target_id || `sum-${idx}`);
        const executionTarget: ExecutionTarget =
          s.target_type === 'cloud_model' || String(s.target_type || '').includes('cloud')
            ? 'cloud_model'
            : 'local_ollama';
        const domain =
          normalizeOptionalDomain(
            String(s.energy_basis || '').includes('cloud') ? 'cloud_server' : s.energy_domain
          ) ?? 'unknown';
        const method = normalizeOptionalMethod(s.energy_basis);
        const acc = typeof s.accuracy_percent === 'number' ? Math.max(0, Math.min(1, s.accuracy_percent / 100)) : null;
        const total = typeof s.total_runs === 'number' ? s.total_runs : null;
        const verifiable = typeof s.verifiable_runs === 'number' ? s.verifiable_runs : null;
        const coverage = total && total > 0 && verifiable !== null ? Math.min(1, verifiable / total) : null;
        const meanGross = typeof s.gross_energy_mean_j === 'number' ? s.gross_energy_mean_j : null;
        const ecpcVal = typeof s.ecpc_verifiable_j === 'number' ? s.ecpc_verifiable_j : null;
        const netMean = typeof s.net_or_modelled_energy_mean_j === 'number' ? s.net_or_modelled_energy_mean_j : null;
        const matchedSummaryRuns = runs.filter(
          (r) => (r as any).target_id === id || r.modelName === String(s.model_name || '')
        );

        const stats = buildStatsFromRuns(matchedSummaryRuns, domain, method, undefined, {
          totalAttempts: total ?? undefined,
          scoredCount: verifiable ?? undefined,
          correctCount: typeof s.correct_runs === 'number' ? s.correct_runs : undefined,
          accuracyScored: acc,
          meanGrossEnergyJ: meanGross,
          meanIncrementalEnergyJ: netMean,
          ecpcGrossJ: ecpcVal,
          meanLatencyMs: typeof s.latency_mean_s === 'number' ? Math.round(s.latency_mean_s * 1000) : undefined,
          measuredEnergyCoverage: coverage
        });
        statsMap.set(id, stats);

        return {
          id,
          label: String(s.model_name || s.target_id || `Model ${idx + 1}`),
          executionTarget,
          datasetId: String(loadedPayload?.metadata?.suite_name || loadedPayload?.title || 'thesis-benchmark'),
          datasetRevision: String(loadedPayload?.schema_version || '1.0.0'),
          split: String(s.baseline_protocol || 'suite'),
          scorerId: 'thesis-benchmark-suite',
          scorerVersion: '1.0.0',
          energyMethod: method || 'unspecified',
          evaluationLayer: 'L2_deterministic' as MaefParetoEvaluationLayer,
          judgeCalibrationStatus: null,
          accuracyScored: acc,
          coverage,
          energyPerCorrectJ: pickParetoValue(ecpcVal, stats.ecpcIncrementalJ, meanGross, netMean),
          ecpcGrossJ: ecpcVal,
          ecpcIncrementalJ: stats.ecpcIncrementalJ,
          energyPerOutputTokenCorrectResponsesJ: stats.grossJPerOutputToken,
          grossJPerOutputToken: stats.grossJPerOutputToken,
          incrementalJPerOutputToken: stats.incrementalJPerOutputToken,
          meanEnergyPerAttemptJ: meanGross,
          ci95Accuracy: stats.ci95,
          domain
        };
      });
      return {
        paretoPartitions: computePartitionedParetoFrontiers(normalized),
        candidateStatsMap: statsMap
      };
    }

    // 5. Fallback: derive directly from `runs`
    if (runs.length === 0) {
      return { paretoPartitions: [] as ParetoPartitionGroup[], candidateStatsMap: statsMap };
    }

    const grouped = new Map<string, {
      label: string;
      executionTarget: ExecutionTarget;
      domain: EnergyDomain | null;
      energyMethod: string | null;
      evaluationLayer: MaefParetoEvaluationLayer;
      scorerId: string;
      runs: NormalizedViewerRun[];
    }>();

    for (const run of runs) {
      const label = run.modelName || run.modelTag || 'unknown-model';
      const isCloudSource =
        run.executionTarget === 'cloud_model' ||
        run.sourceMode === 'cloud_api_live' ||
        run.sourceMode === 'cloud_simulator' ||
        String(run.sourceMode).includes('cloud');
      const executionTarget: ExecutionTarget = isCloudSource ? 'cloud_model' : 'local_ollama';
      const domain = run._energyDomain;
      const energyMethod = run._energyMethod;
      const rawLayer = run.evaluation?.activeEvaluationLayer;
      const evaluationLayer: MaefParetoEvaluationLayer =
        rawLayer && rawLayer !== 'none' ? rawLayer : 'L2_deterministic';
      const scorerId = run.evaluation?.scorerId || 'schema-validator';
      const key = `${label}__${executionTarget}__${evaluationLayer}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.runs.push(run);
        if ((!existing.domain || existing.domain === 'unavailable' || existing.domain === 'unknown') && domain && domain !== 'unavailable') {
          existing.domain = domain;
        }
        if (!existing.energyMethod && energyMethod) {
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
      const stats = buildStatsFromRuns(grp.runs, grp.domain, grp.energyMethod);
      statsMap.set(key, stats);
      const effectiveDomain: EnergyDomain = grp.domain ?? 'unknown';
      return {
        id: key,
        label: grp.label,
        executionTarget: grp.executionTarget,
        datasetId: datasetLabel,
        datasetRevision: '1.0.0',
        split: 'suite',
        scorerId: grp.scorerId,
        scorerVersion: '1.0.0',
        energyMethod: grp.energyMethod || 'unspecified',
        evaluationLayer: grp.evaluationLayer,
        judgeCalibrationStatus: null,
        accuracyScored: stats.accuracyScored,
        coverage: stats.measuredEnergyCoverage,
        energyPerCorrectJ: pickParetoValue(
          stats.ecpcGrossJ,
          stats.ecpcIncrementalJ,
          stats.meanGrossEnergyJ,
          stats.meanIncrementalEnergyJ
        ),
        ecpcGrossJ: stats.ecpcGrossJ,
        ecpcIncrementalJ: stats.ecpcIncrementalJ,
        energyPerOutputTokenCorrectResponsesJ: stats.grossJPerOutputToken,
        grossJPerOutputToken: stats.grossJPerOutputToken,
        incrementalJPerOutputToken: stats.incrementalJPerOutputToken,
        meanEnergyPerAttemptJ: stats.meanGrossEnergyJ,
        ci95Accuracy: stats.ci95,
        domain: effectiveDomain
      };
    });

    return {
      paretoPartitions: computePartitionedParetoFrontiers(derivedCandidates),
      candidateStatsMap: statsMap
    };
  }, [candidates, mudilabAggregates, runs, loadedPayload, paretoEnergyAxis, lang]);

  const activePartition = useMemo(() => {
    if (paretoPartitions.length === 0) return null;
    const explicit = selectedPartitionKey
      ? paretoPartitions.find(p => p.partitionKey === selectedPartitionKey)
      : undefined;
    if (explicit) return explicit;
    const scored = [...paretoPartitions].sort((a, b) => {
      const aAvail = a.domain !== 'unavailable' && a.domain !== 'unknown' ? 1 : 0;
      const bAvail = b.domain !== 'unavailable' && b.domain !== 'unknown' ? 1 : 0;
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
      const accA = a.accuracyScored ?? -1;
      const accB = b.accuracyScored ?? -1;
      if (Math.abs(accB - accA) > 1e-6) {
        return accB - accA;
      }
      const eA = a.energyPerCorrectJ ?? a.meanEnergyPerAttemptJ ?? Number.POSITIVE_INFINITY;
      const eB = b.energyPerCorrectJ ?? b.meanEnergyPerAttemptJ ?? Number.POSITIVE_INFINITY;
      return eA - eB;
    });
  }, [activePartition]);

  // Level 1 – Executive Summary across all loaded runs / active partition
  const executiveSummary = useMemo(() => {
    const activeRuns = runs.filter((r) => r._executionStatus !== 'FAILED_BEFORE_INFERENCE');
    const totalAttempts = runs.length;
    const completedCount = runs.filter((r) => r._executionStatus === 'COMPLETED').length;
    const partialCount = runs.filter((r) => r._executionStatus === 'PARTIAL').length;
    const failedCount = runs.filter((r) => r._executionStatus === 'FAILED_BEFORE_INFERENCE').length;
    const scoredRuns = runs.filter((r) => r._scoringStatus === 'SCORED');
    const correctRuns = scoredRuns.filter(
      (r) => r.evaluation?.correctnessVerdict === 'correct' || r.evaluation?.isCorrect === true
    );
    const operationalErrorRate = totalAttempts > 0 ? failedCount / totalAttempts : null;
    const accuracyScored = scoredRuns.length > 0 ? correctRuns.length / scoredRuns.length : null;

    // Fallback to rankedCandidates[0] when a summary-only report has no `runs` array
    if (totalAttempts === 0 && rankedCandidates.length > 0) {
      const top = rankedCandidates[0];
      const topStats = candidateStatsMap.get(top.id);
      return {
        scopeLabel: top.label,
        totalAttempts: topStats?.totalAttempts ?? null,
        completedCount: topStats?.completedCount ?? null,
        failedCount: topStats?.failedBeforeInferenceCount ?? null,
        operationalErrorRate: topStats?.operationalErrorRate ?? null,
        scoredCount: topStats?.scoredCount ?? null,
        correctCount: topStats?.correctCount ?? null,
        accuracyScored: topStats?.accuracyScored ?? top.accuracyScored,
        ci95: topStats?.ci95 ?? top.ci95Accuracy,
        meanIncJ: topStats?.meanIncrementalEnergyJ ?? null,
        meanGrossJ: topStats?.meanGrossEnergyJ ?? top.meanEnergyPerAttemptJ,
        ecpcIncJ: topStats?.ecpcIncrementalJ ?? top.ecpcIncrementalJ ?? null,
        ecpcGrossJ: topStats?.ecpcGrossJ ?? top.ecpcGrossJ ?? top.energyPerCorrectJ,
        correctOnlyGrossJ: topStats?.correctOnlyMeanGrossJ ?? null,
        correctOnlyIncJ: topStats?.correctOnlyMeanIncrementalJ ?? null,
        meanLatencyMs: topStats?.meanLatencyMs ?? null,
        medianLatencyMs: topStats?.medianLatencyMs ?? null,
        p95LatencyMs: topStats?.p95LatencyMs ?? null,
        meanTps: topStats?.meanTps ?? null,
        measuredCount: topStats?.measuredEnergyCount ?? null,
        measuredDenom: topStats?.totalAttempts ?? null,
        coverageRatio: topStats?.measuredEnergyCoverage ?? top.coverage,
        qualityLabel: topStats?.qualityLabel ?? (isIt ? 'Non disponibile' : 'Unavailable'),
        qualityPillClass: topStats?.qualityPillClass ?? 'bg-slate-800/80 text-slate-300 border-slate-700',
        provenanceLabel: topStats?.provenanceLabel ?? (isIt ? 'Non disponibile' : 'Unavailable'),
        provenancePillClass: topStats?.provenancePillClass ?? 'bg-slate-800/80 text-slate-300 border-slate-700'
      };
    }

    if (totalAttempts === 0) return null;

    const grossRuns = activeRuns.filter(
      (r) => typeof r.totalJoules === 'number' && Number.isFinite(r.totalJoules) && r.totalJoules >= 0
    );
    const incRuns = activeRuns.filter(
      (r) => typeof r.incrementalJoules === 'number' && Number.isFinite(r.incrementalJoules)
    );
    const usableRuns = activeRuns.filter(
      (r) =>
        (typeof r.totalJoules === 'number' && Number.isFinite(r.totalJoules) && r.totalJoules >= 0) ||
        (typeof r.incrementalJoules === 'number' && Number.isFinite(r.incrementalJoules))
    );

    const grossSum = grossRuns.reduce((a, r) => a + (r.totalJoules as number), 0);
    const incSum = incRuns.reduce((a, r) => a + (r.incrementalJoules as number), 0);
    const meanGrossJ = grossRuns.length > 0 ? grossSum / grossRuns.length : null;
    const meanIncJ = incRuns.length > 0 ? incSum / incRuns.length : null;

    const grossCorrect = correctRuns.filter(
      (r) => typeof r.totalJoules === 'number' && Number.isFinite(r.totalJoules) && r.totalJoules >= 0
    );
    const incCorrect = correctRuns.filter(
      (r) => typeof r.incrementalJoules === 'number' && Number.isFinite(r.incrementalJoules)
    );
    const ecpcGrossJ = grossCorrect.length > 0 && grossRuns.length > 0 ? grossSum / grossCorrect.length : null;
    const ecpcIncJ = incCorrect.length > 0 && incRuns.length > 0 ? incSum / incCorrect.length : null;
    const correctOnlyGrossJ =
      grossCorrect.length > 0
        ? grossCorrect.reduce((a, r) => a + (r.totalJoules as number), 0) / grossCorrect.length
        : null;
    const correctOnlyIncJ =
      incCorrect.length > 0
        ? incCorrect.reduce((a, r) => a + (r.incrementalJoules as number), 0) / incCorrect.length
        : null;

    const latVals = activeRuns
      .map((r) => r._latencyMs)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0)
      .sort((a, b) => a - b);
    const meanLatencyMs = latVals.length > 0 ? latVals.reduce((a, b) => a + b, 0) / latVals.length : null;
    const medianLatencyMs = percentileSorted(latVals, 0.5);
    const p95LatencyMs = percentileSorted(latVals, 0.95);

    const tpsVals = activeRuns
      .map((r) => r._tps)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
    const meanTps = tpsVals.length > 0 ? tpsVals.reduce((a, b) => a + b, 0) / tpsVals.length : null;

    // Overall quality & provenance summary across active runs (never claims hardware measurement if absent or mixed)
    const runStatuses = activeRuns.map((r) => normalizeRawQualityStatus(r.rawStatus || r.qualityStatus));
    let overallRaw: RawQualityStatus = 'UNAVAILABLE';
    if (runStatuses.length > 0) {
      if (runStatuses.every((s) => s === 'VALID')) overallRaw = 'VALID';
      else if (runStatuses.some((s) => s === 'VALID' || s === 'QUALIFIED')) overallRaw = 'QUALIFIED';
      else if (runStatuses.some((s) => s === 'INCONCLUSIVE')) overallRaw = 'INCONCLUSIVE';
      else if (runStatuses.some((s) => s === 'INVALID')) overallRaw = 'INVALID';
    }
    const provLabels = Array.from(
      new Set(
        activeRuns
          .map((r) =>
            resolveEnergyProvenanceDescriptor(
              { domain: r._energyDomain, method: r._energyMethod, isSimulated: r.isSimulated },
              lang,
              normalizeRawQualityStatus(r.rawStatus || r.qualityStatus)
            )
          )
          .filter((p) => p.category !== 'unavailable')
          .map((p) => p.label)
      )
    );
    const provenanceLabel =
      provLabels.length === 1
        ? provLabels[0]
        : provLabels.length > 1
          ? isIt
            ? `Mista (${provLabels.join(' + ')})`
            : `Mixed (${provLabels.join(' + ')})`
          : isIt
            ? 'Non disponibile'
            : 'Unavailable';

    const repRun = activeRuns.find((r) => r._energyDomain && r._energyDomain !== 'unavailable' && r._energyDomain !== 'unknown');
    const qDesc = getQualityDisplayDescriptor(overallRaw, lang, {
      domain: provLabels.length <= 1 ? (repRun?._energyDomain ?? activeRuns[0]?._energyDomain) : undefined,
      method: provLabels.length <= 1 ? (repRun?._energyMethod ?? activeRuns[0]?._energyMethod) : undefined,
      isSimulated: activeRuns.some((r) => r.isSimulated)
    });

    // Wilson CI when scored > 0
    let ci95: [number, number] | null = null;
    if (scoredRuns.length > 0) {
      const z = 1.959963984540054;
      const n = scoredRuns.length;
      const p = correctRuns.length / n;
      const denom = 1 + (z * z) / n;
      const center = (p + (z * z) / (2 * n)) / denom;
      const margin = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / denom;
      ci95 = [Math.max(0, center - margin), Math.min(1, center + margin)];
    }

    return {
      scopeLabel:
        rankedCandidates.length > 1
          ? isIt
            ? `Riepilogo globale (${rankedCandidates.length} configurazioni)`
            : `Overall Summary (${rankedCandidates.length} configurations)`
          : runs[0]?.modelName || 'Report',
      totalAttempts,
      completedCount: completedCount + partialCount,
      failedCount,
      operationalErrorRate,
      scoredCount: scoredRuns.length,
      correctCount: correctRuns.length,
      accuracyScored,
      ci95,
      meanIncJ,
      meanGrossJ,
      ecpcIncJ,
      ecpcGrossJ,
      correctOnlyGrossJ,
      correctOnlyIncJ,
      meanLatencyMs,
      medianLatencyMs,
      p95LatencyMs,
      meanTps,
      measuredCount: usableRuns.length,
      measuredDenom: totalAttempts,
      coverageRatio: totalAttempts > 0 ? usableRuns.length / totalAttempts : null,
      qualityLabel: qDesc.qualityLabel,
      qualityPillClass: qDesc.pillClass,
      provenanceLabel,
      provenancePillClass: 'bg-slate-900 text-slate-200 border-slate-700'
    };
  }, [runs, rankedCandidates, candidateStatsMap, lang, isIt]);

  const filteredDiagnosticsRuns = useMemo(() => {
    if (diagnosticsFilter === 'completed') {
      return runs.filter((r) => r._executionStatus !== 'FAILED_BEFORE_INFERENCE');
    }
    if (diagnosticsFilter === 'errors') {
      return runs.filter((r) => r._executionStatus === 'FAILED_BEFORE_INFERENCE');
    }
    if (diagnosticsFilter === 'correct') {
      return runs.filter((r) => r.evaluation?.correctnessVerdict === 'correct' || r.evaluation?.isCorrect === true);
    }
    return runs;
  }, [runs, diagnosticsFilter]);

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
        const val = c.meanEnergyPerAttemptJ ?? c.ecpcIncrementalJ;
        return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : null;
      }
      if (paretoEnergyAxis === 'ecpc_inc') {
        const val = c.ecpcIncrementalJ;
        return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : null;
      }
      return typeof c.energyPerCorrectJ === 'number' && Number.isFinite(c.energyPerCorrectJ)
        ? c.energyPerCorrectJ
        : null;
    };

    const plottable = part.candidates.filter(
      (c) => c.accuracyScored !== null && getEnergyValue(c) !== null
    );
    const maxEnergy = Math.max(1, ...plottable.map(c => getEnergyValue(c) ?? 0));
    const xPadMax = maxEnergy * 1.15;
    const frontierPts = plottable
      .filter(c => c.isOnFrontier)
      .sort((a, b) => (getEnergyValue(a) ?? 0) - (getEnergyValue(b) ?? 0))
      .map(c => {
        const x = padL + ((getEnergyValue(c) ?? 0) / xPadMax) * plotW;
        const y = padT + (1 - (c.accuracyScored ?? 0)) * plotH;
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
            ? (isIt ? 'Energia Media per Tentativo (J — minore è meglio) →' : 'Mean Energy per Attempt (J — lower is better) →')
            : paretoEnergyAxis === 'ecpc_inc'
              ? (isIt ? 'ECPC Incrementale (J/risposta corretta — minore è meglio) →' : 'ECPC Incremental (J/correct answer — lower is better) →')
              : (isIt ? 'ECPC Lordo (J/risposta corretta — minore è meglio) →' : 'ECPC Gross (J/correct answer — lower is better) →')}
        </text>
        <text
          x={expanded ? 16 : 12}
          y={padT + plotH / 2}
          fill="#94a3b8"
          fontSize={fontTitle}
          textAnchor="middle"
          transform={`rotate(-90 ${expanded ? 16 : 12} ${padT + plotH / 2})`}
        >
          {isIt ? 'Accuratezza su risposte valutate (%) ↑' : 'Scored Accuracy (%) ↑'}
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
          const acc = c.accuracyScored ?? 0;
          const x = padL + (eVal / xPadMax) * plotW;
          const y = padT + (1 - acc) * plotH;
          const nearRight = x > padL + plotW * 0.62;
          const labelYOffset = ptIdx % 2 === 0 ? -(expanded ? 10 : 7) : (expanded ? 15 : 10);
          return (
            <g key={c.id}>
              <title>
                {`${c.label}: ${(acc * 100).toFixed(1)}% | ${eVal.toFixed(2)} J${c.isOnFrontier ? (isIt ? ' (Frontiera di Pareto)' : ' (Pareto Frontier)') : ''}`}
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
                {compactLabel(c.label)} ({(acc * 100).toFixed(0)}%, {eVal.toFixed(1)}J)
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
        p.candidates.map((c) => {
          const extra = candidateStatsMap.get(c.id);
          return {
            ...(c as unknown as Record<string, unknown>),
            grossJPerOutputToken: extra?.grossJPerOutputToken ?? c.grossJPerOutputToken ?? null,
            incrementalJPerOutputToken: extra?.incrementalJPerOutputToken ?? c.incrementalJPerOutputToken ?? null
          };
        })
      );
    }
    return candidates;
  }, [paretoPartitions, candidateStatsMap, candidates]);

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
        label: isIt ? 'Report HTML' : 'HTML Report',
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
  }, [loadedPayload, runs, exportableCandidates, isIt]);

  return (
    <div className="space-y-6">
      <GoogleDriveExporter
        lang={lang}
        artifacts={driveArtifacts}
        contextLabel={loadedPayload ? String(loadedPayload.fileId || 'Report') : undefined}
        emptyMessage={
          isIt
            ? 'Seleziona un risultato dall’archivio qui sotto oppure carica un file JSON/JSONL per esportarlo nel tuo Google Drive.'
            : 'Select a saved result below or upload a JSON/JSONL file to export it to your Google Drive.'
        }
      />

      {/* Header */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-black text-white flex items-center gap-2">
            <FileBarChart2 className="w-5 h-5 text-emerald-400" />
            {isIt ? 'Pagina Web Lettura Risultati & Report Salvati' : 'Saved Result Files & Interactive Web Report Viewer'}
          </h2>
          <p className="text-xs text-slate-400 mt-1 max-w-2xl">
            {isIt
              ? 'Consulta i file risultati archiviati in casualwatt_v2_runs/ui_results/ o sul Sensor Bridge, carica file .json/.jsonl locali ed esporta report HTML autonomi o CSV canonici.'
              : 'Browse result files stored in casualwatt_v2_runs/ui_results/ or on the Python Bridge, load local .json/.jsonl files, and export standalone HTML reports or canonical CSV.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title={isIt ? 'Apri e visualizza un file risultati .json o .jsonl dal tuo PC' : 'Load and inspect a .json or .jsonl results file from disk'}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold border border-slate-700"
          >
            <Upload className="w-3.5 h-3.5 text-amber-400" />
            {isIt ? 'Carica File (.json/.jsonl)' : 'Load Local File'}
          </button>
          <button
            type="button"
            onClick={refreshFiles}
            title={isIt ? 'Ricarica l’elenco dei file salvati in ui_results/ e dal Bridge Python' : 'Refresh saved result files from ui_results/ and Python Bridge'}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoadingList ? 'animate-spin' : ''}`} />
            {isIt ? 'Aggiorna Archivio' : 'Refresh Archive'}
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
              {isIt ? `File Archiviati (${files.length})` : `Archived Files (${files.length})`}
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
                    title={isIt ? `Carica report ${f.fileName} (${f.source})` : `Load report ${f.fileName} (${f.source})`}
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
              {isIt
                ? 'Nessun file salvato su disco ancora. Esegui un test o confronto per generare i primi file.'
                : 'No saved files on disk yet. Run a benchmark or comparison to create result files.'}
            </div>
          )}
        </div>

        {/* Right Main Area: 3-Level Detailed Report Viewer */}
        <div className="lg:col-span-8 space-y-4">
          {loadedPayload ? (
            <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl space-y-6">
              {/* Report Title & Exports */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-4">
                <div>
                  <span className="text-[10px] font-mono uppercase tracking-wider text-emerald-400">
                    {String(
                      loadedPayload.reportKind ||
                        (loadedPayload.suiteType ? `NCAS GENERALIZATION (${loadedPayload.suiteType})` : 'REPORT')
                    )}{' '}
                    •{' '}
                    {String(
                      loadedPayload.savedAtUtc ||
                        loadedPayload.wallTimeUtc ||
                        (loadedPayload.suiteId
                          ? `${loadedPayload.suiteId} · ${loadedPayload.model || ''} · ${loadedPayload.split || ''}`
                          : '')
                    )}
                  </span>
                  <h3 className="text-lg font-black text-white mt-0.5">
                    {String(
                      loadedPayload.title ||
                        (loadedPayload.suiteId
                          ? `${loadedPayload.suiteId} — ${loadedPayload.model || 'Model'}`
                          : loadedPayload.modelName || loadedPayload.fileId || 'CasualWatt Report')
                    )}
                  </h3>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadHtmlReport}
                    title={isIt ? 'Scarica un report HTML autonomo pronto per la stampa o condivisione' : 'Download standalone HTML report ready for printing or sharing'}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold"
                  >
                    <FileCode className="w-3.5 h-3.5" /> HTML Report
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadCsv}
                    title={isIt ? 'Esporta le run canoniche in CSV con metriche energetiche, qualità e soglie Gate' : 'Export canonical runs to CSV including energy metrics, quality, and Gate thresholds'}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold border border-slate-700"
                  >
                    <Download className="w-3.5 h-3.5 text-emerald-400" /> CSV
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadJson}
                    title={isIt ? 'Scarica il bundle JSON completo con tutti i metadati della sessione' : 'Download full JSON payload with complete session metadata'}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold border border-slate-700"
                  >
                    <Download className="w-3.5 h-3.5 text-teal-400" /> JSON
                  </button>
                </div>
              </div>

              {/* ===================================================================== */}
              {/* NCAS GENERALIZATION (SCM / SMT) — STRATEGIE & MCNEMAR                 */}
              {/* ===================================================================== */}
              {loadedPayload.summaryByStrategy && typeof loadedPayload.summaryByStrategy === 'object' && (
                <section className="bg-slate-950/75 border border-emerald-500/30 rounded-xl p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                    <div>
                      <span className="text-[10px] font-mono uppercase tracking-wider text-emerald-400 block">
                        {isIt
                          ? 'Report Generalizzazione NCAS (SCM Continui / Vincoli SMT)'
                          : 'NCAS Generalization Report (Continuous SCM / SMT Constraints)'}
                      </span>
                      <h4 className="text-sm font-bold text-white mt-0.5">
                        {String(loadedPayload.suiteId || loadedPayload.suiteType || 'Generalization Suite')} ·{' '}
                        {String(loadedPayload.model || '')} ({String(loadedPayload.backend || 'local')} · split:{' '}
                        {String(loadedPayload.split || 'held-out')})
                      </h4>
                    </div>
                    {loadedPayload.oracleVersion && (
                      <span className="text-[10px] font-mono text-slate-400 bg-slate-900 border border-slate-800 px-2.5 py-1 rounded-lg">
                        Oracle: {String(loadedPayload.oracleVersion)}
                      </span>
                    )}
                  </div>

                  <div className="overflow-x-auto border border-slate-800 rounded-xl">
                    <table className="w-full text-left text-xs tabular-nums">
                      <thead className="bg-slate-950 text-[10px] uppercase text-slate-400 border-b border-slate-800">
                        <tr>
                          <th className="px-3 py-2">{isIt ? 'Strategia' : 'Strategy'}</th>
                          <th className="px-3 py-2">{isIt ? 'Accuratezza' : 'Accuracy'}</th>
                          <th className="px-3 py-2">{isIt ? 'Base / Variante' : 'Base / Variant'}</th>
                          <th className="px-3 py-2">{isIt ? 'Latenza media' : 'Mean Latency'}</th>
                          <th className="px-3 py-2">{isIt ? 'Energia & ECPC' : 'Energy & ECPC'}</th>
                          <th className="px-3 py-2">{isIt ? 'Micro-Repair B5' : 'B5 Repairs'}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70 font-mono">
                        {(Array.isArray(loadedPayload.strategies)
                          ? loadedPayload.strategies
                          : Object.keys(loadedPayload.summaryByStrategy)
                        ).map((sid: string) => {
                          const row = loadedPayload.summaryByStrategy[sid];
                          if (!row) return null;
                          const byVar = row.byVariant || {};
                          const baseV = byVar.base;
                          const altKey = byVar.perturbed ? 'perturbed' : byVar.isomorphic ? 'isomorphic' : null;
                          const altV = altKey ? byVar[altKey] : null;
                          return (
                            <tr key={sid} className="bg-slate-900/40">
                              <td className="px-3 py-2 font-sans font-bold text-white">{sid}</td>
                              <td className="px-3 py-2 text-emerald-300 font-bold">
                                {(Number(row.accuracy ?? 0) * 100).toFixed(1)}% ({row.correct ?? 0}/{row.n ?? 0})
                              </td>
                              <td className="px-3 py-2 text-slate-300">
                                {baseV ? `base ${(baseV.accuracy * 100).toFixed(0)}% (${baseV.correct}/${baseV.n})` : '—'}
                                {altV ? ` · ${altKey} ${(altV.accuracy * 100).toFixed(0)}% (${altV.correct}/${altV.n})` : ''}
                              </td>
                              <td className="px-3 py-2 text-cyan-300">{formatLatencyMsOrS(row.meanLatencyMs)}</td>
                              <td className="px-3 py-2 text-slate-300">
                                {row.ecpcJoulesPerCorrect != null
                                  ? `${Number(row.ecpcJoulesPerCorrect).toFixed(2)} J/corr`
                                  : row.totalEnergyJ != null
                                    ? `${Number(row.totalEnergyJ).toFixed(2)} J tot`
                                    : isIt
                                      ? 'Bridge non attivo'
                                      : 'Bridge unavailable'}
                              </td>
                              <td className="px-3 py-2 text-amber-300">{row.repairsTotal ?? 0}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {Array.isArray(loadedPayload.pairwiseMcNemar) && loadedPayload.pairwiseMcNemar.length > 0 && (
                    <div className="bg-slate-900/70 border border-slate-800 rounded-lg p-3 space-y-1.5">
                      <span className="text-[10px] font-mono uppercase tracking-wider text-teal-400 block">
                        {isIt ? 'Test di McNemar Appaiati (esatto a due code)' : 'Paired Exact Two-Sided McNemar Tests'}
                      </span>
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-[11px] font-mono">
                        {loadedPayload.pairwiseMcNemar.map((m: any, idx: number) => (
                          <div
                            key={`${m.strategyA}_${m.strategyB}_${idx}`}
                            className="bg-slate-950/80 border border-slate-800 rounded-lg px-2.5 py-2 text-slate-300"
                          >
                            <div className="text-white font-semibold truncate">
                              {m.strategyA} vs {m.strategyB}
                            </div>
                            <div className="text-slate-400 mt-0.5">
                              n={m.nPaired} · A-only={m.aOnlyCorrect} · B-only={m.bOnlyCorrect} ·{' '}
                              <span className={Number(m.pValueExact) < 0.05 ? 'text-emerald-400 font-bold' : 'text-amber-300'}>
                                p={Number(m.pValueExact).toFixed(4)}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </section>
              )}

              {/* ===================================================================== */}
              {/* LIVELLO 1 – RIEPILOGO IMMEDIATO                                       */}
              {/* ===================================================================== */}
              {executiveSummary && (
                <section className="bg-slate-950/75 border border-slate-800 rounded-xl p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
                    <div>
                      <span className="text-[10px] font-mono uppercase tracking-wider text-cyan-400 block">
                        {isIt ? 'Livello 1 · Riepilogo immediato' : 'Level 1 · Executive Summary'}
                      </span>
                      <h4 className="text-sm font-bold text-white mt-0.5">
                        {isIt ? 'Riepilogo prestazioni del report' : 'Performance Summary'}
                      </h4>
                      <span className="text-[11px] font-mono text-slate-400">{executiveSummary.scopeLabel}</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`px-2.5 py-1 rounded-lg border text-xs font-bold whitespace-nowrap ${executiveSummary.qualityPillClass}`}>
                        {isIt ? 'Qualità:' : 'Quality:'} {executiveSummary.qualityLabel}
                      </span>
                      <span className={`px-2.5 py-1 rounded-lg border text-xs font-semibold whitespace-nowrap ${executiveSummary.provenancePillClass}`}>
                        {isIt ? 'Provenienza:' : 'Provenance:'} {executiveSummary.provenanceLabel}
                      </span>
                    </div>
                  </div>

                  {/* Operational & Scoring Counts Strip */}
                  <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono text-slate-300 bg-slate-900/70 border border-slate-800 rounded-lg px-3 py-2">
                    <span>
                      {isIt ? 'Tentativi totali:' : 'Total attempts:'}{' '}
                      <strong className="text-white">{executiveSummary.totalAttempts ?? '—'}</strong>
                    </span>
                    <span className="text-slate-600">·</span>
                    <span>
                      {isIt ? 'Inferenze completate:' : 'Completed inferences:'}{' '}
                      <strong className="text-cyan-300">{executiveSummary.completedCount ?? '—'}</strong>
                    </span>
                    <span className="text-slate-600">·</span>
                    <span>
                      {isIt ? 'Risposte valutate:' : 'Scored responses:'}{' '}
                      <strong className="text-teal-300">{executiveSummary.scoredCount ?? '—'}</strong>
                    </span>
                    <span className="text-slate-600">·</span>
                    <span>
                      {isIt ? 'Corrette:' : 'Correct:'}{' '}
                      <strong className="text-emerald-300">{executiveSummary.correctCount ?? '—'}</strong>
                    </span>
                    <span className="text-slate-600">·</span>
                    <span>
                      {isIt ? 'Errori operativi:' : 'Operational errors:'}{' '}
                      <strong className={(executiveSummary.failedCount ?? 0) > 0 ? 'text-rose-400' : 'text-slate-300'}>
                        {executiveSummary.failedCount ?? '—'}
                        {executiveSummary.operationalErrorRate !== null
                          ? ` (${(executiveSummary.operationalErrorRate * 100).toFixed(1)}%)`
                          : ''}
                      </strong>
                    </span>
                  </div>

                  {/* 5 Executive Metric Cards */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3 tabular-nums">
                    {/* 1. ENERGIA INCREMENTALE REALE */}
                    <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3.5 flex flex-col justify-between space-y-2">
                      <div>
                        <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 block">
                          1. {isIt ? 'Energia incrementale reale' : 'Real incremental energy'}
                        </span>
                        <div className="text-xl font-black font-mono text-white mt-1">
                          {formatJ(executiveSummary.meanIncJ)}
                        </div>
                        <span className="text-[10px] text-slate-400 block mt-0.5">
                          {isIt ? 'Consumo esecuzione − baseline' : 'Execution energy − baseline'}
                        </span>
                      </div>
                      <div className="pt-2 border-t border-slate-800/80 text-[10px] font-mono text-slate-400">
                        {isIt ? 'Energia lorda media:' : 'Mean gross energy:'}{' '}
                        <strong className="text-rose-300">{formatJ(executiveSummary.meanGrossJ)}</strong>
                      </div>
                    </div>

                    {/* 2. Accuratezza */}
                    <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3.5 flex flex-col justify-between space-y-2">
                      <div>
                        <span className="text-[10px] font-bold uppercase tracking-wider text-teal-400 block">
                          2. {isIt ? 'Accuratezza (valutate)' : 'Accuracy (scored)'}
                        </span>
                        <div className="text-xl font-black font-mono text-white mt-1">
                          {executiveSummary.accuracyScored !== null
                            ? `${(executiveSummary.accuracyScored * 100).toFixed(1)}%`
                            : '—'}
                        </div>
                        <span className="text-[10px] text-slate-400 font-mono block mt-0.5">
                          {executiveSummary.correctCount ?? '—'} {isIt ? 'corrette' : 'correct'} /{' '}
                          {executiveSummary.scoredCount ?? '—'} {isIt ? 'valutate' : 'scored'}
                        </span>
                      </div>
                      <div className="pt-2 border-t border-slate-800/80 text-[10px] font-mono text-slate-400">
                        IC 95%:{' '}
                        <strong className="text-slate-200">
                          {executiveSummary.ci95
                            ? `${(executiveSummary.ci95[0] * 100).toFixed(1)}% – ${(executiveSummary.ci95[1] * 100).toFixed(1)}%`
                            : isIt
                              ? 'Non disponibile'
                              : 'Unavailable'}
                        </strong>
                      </div>
                    </div>

                    {/* 3. ECPC incrementale & ECPC lordo */}
                    <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3.5 flex flex-col justify-between space-y-2">
                      <div>
                        <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-300 block">
                          3. {isIt ? 'ECPC (tutti i tentativi / corrette)' : 'ECPC (all attempts / correct)'}
                        </span>
                        <div className="text-sm font-black font-mono text-emerald-300 mt-1">
                          {isIt ? 'Inc:' : 'Inc:'} {formatJ(executiveSummary.ecpcIncJ)}
                          <span className="text-[10px] font-normal text-slate-400"> / {isIt ? 'corretta' : 'correct'}</span>
                        </div>
                        <div className="text-sm font-black font-mono text-rose-300">
                          {isIt ? 'Lordo:' : 'Gross:'} {formatJ(executiveSummary.ecpcGrossJ)}
                          <span className="text-[10px] font-normal text-slate-400"> / {isIt ? 'corretta' : 'correct'}</span>
                        </div>
                      </div>
                      <div className="pt-2 border-t border-slate-800/80 text-[10px] font-mono text-slate-400">
                        {isIt ? 'Solo risposte corrette:' : 'Correct-only mean:'}{' '}
                        <strong className="text-slate-200">
                          {formatJ(executiveSummary.correctOnlyGrossJ)}
                        </strong>
                        {executiveSummary.correctOnlyIncJ !== null && (
                          <span> ({isIt ? 'inc' : 'inc'} {formatJ(executiveSummary.correctOnlyIncJ)})</span>
                        )}
                      </div>
                    </div>

                    {/* 4. Latenza & Throughput */}
                    <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3.5 flex flex-col justify-between space-y-2">
                      <div>
                        <span className="text-[10px] font-bold uppercase tracking-wider text-cyan-400 block">
                          4. {isIt ? 'Latenza & Throughput' : 'Latency & Throughput'}
                        </span>
                        <div className="text-xl font-black font-mono text-white mt-1">
                          {formatLatencyMsOrS(executiveSummary.meanLatencyMs)}
                        </div>
                        <span className="text-[10px] text-slate-400 font-mono block mt-0.5">
                          {isIt ? 'Mediana:' : 'Median:'} {formatLatencyMsOrS(executiveSummary.medianLatencyMs)} · P95:{' '}
                          {formatLatencyMsOrS(executiveSummary.p95LatencyMs)}
                        </span>
                      </div>
                      <div className="pt-2 border-t border-slate-800/80 text-[10px] font-mono text-slate-400">
                        Throughput:{' '}
                        <strong className="text-cyan-300">
                          {executiveSummary.meanTps !== null ? `${executiveSummary.meanTps.toFixed(1)} token/s` : '—'}
                        </strong>
                      </div>
                    </div>

                    {/* 5. Qualità energetica & Copertura */}
                    <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3.5 flex flex-col justify-between space-y-2">
                      <div>
                        <span className="text-[10px] font-bold uppercase tracking-wider text-amber-300 block">
                          5. {isIt ? 'Qualità & Copertura' : 'Quality & Coverage'}
                        </span>
                        <div className="text-base font-black text-white mt-1">
                          {executiveSummary.qualityLabel}
                        </div>
                        <span className="text-[10px] text-slate-300 block mt-0.5">
                          {isIt ? 'Provenienza:' : 'Provenance:'} {executiveSummary.provenanceLabel}
                        </span>
                      </div>
                      <div className="pt-2 border-t border-slate-800/80 text-[10px] font-mono text-slate-400">
                        {isIt ? 'Copertura:' : 'Coverage:'}{' '}
                        <strong className="text-white">
                          {executiveSummary.measuredCount ?? '—'} / {executiveSummary.measuredDenom ?? '—'}
                        </strong>
                        {executiveSummary.coverageRatio !== null &&
                          ` (${(executiveSummary.coverageRatio * 100).toFixed(0)}%)`}
                      </div>
                    </div>
                  </div>

                  <p className="text-[10px] font-mono text-slate-500 flex items-center gap-1.5">
                    <Info className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    {isIt
                      ? 'Il simbolo — indica un dato non disponibile o non applicabile (es. inferenza non avviata prima dell’errore), mai un valore pari a zero. Le esecuzioni fallite prima dell’inferenza sono escluse dalle medie energetiche, di latenza e dal denominatore dell’accuratezza.'
                      : 'The — symbol indicates unavailable or not-applicable data (e.g. failed before inference), never a zero value. Runs failing before inference are excluded from energy, latency, and accuracy denominators.'}
                  </p>
                </section>
              )}

              {/* ===================================================================== */}
              {/* LIVELLO 2 – CONFRONTO TRA MODELLI                                     */}
              {/* ===================================================================== */}
              {activePartition && (
                <section className="space-y-4">
                  <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="text-[10px] font-mono uppercase tracking-wider text-emerald-400 block">
                          {isIt ? 'Livello 2 · Confronto tra modelli (partizione omogenea)' : 'Level 2 · Model Comparison (homogeneous partition)'}
                        </span>
                        <h4 className="text-xs font-bold uppercase tracking-wider text-slate-200 flex items-center gap-1.5 mt-0.5">
                          <Sparkles className="w-4 h-4 text-emerald-400" />
                          {isIt ? 'Grafico di Pareto (Test Selezionato)' : 'Pareto Frontier (Selected Partition)'}
                        </h4>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {paretoPartitions.length > 1 && (
                          <select
                            value={activePartition.partitionKey}
                            onChange={(e) => setSelectedPartitionKey(e.target.value)}
                            aria-label={isIt ? 'Seleziona partizione test' : 'Select test partition'}
                            title={isIt ? 'Cambia partizione per confrontare solo modelli con dominio e metodo omogenei' : 'Switch partition to compare models sharing homogeneous domain and method'}
                            className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-[10px] font-mono text-slate-200 focus:outline-none focus:border-emerald-500"
                          >
                            {paretoPartitions.map(p => (
                              <option key={p.partitionKey} value={p.partitionKey}>
                                {p.executionTarget} • {formatDomainLabel(p.domain, lang)} ({formatMethodLabel(p.energyMethod, lang)})
                              </option>
                            ))}
                          </select>
                        )}

                        <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 rounded-lg p-0.5 text-[10px] font-mono">
                          <button
                            type="button"
                            onClick={() => setParetoEnergyAxis('ecpc')}
                            title={isIt ? 'Asse X = ECPC Lordo: Joule lordi per risposta corretta' : 'X-Axis = ECPC Gross: gross Joules per verified correct answer'}
                            className={`px-2 py-1 rounded-md font-semibold transition-colors ${
                              paretoEnergyAxis === 'ecpc'
                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {isIt ? 'ECPC Lordo' : 'ECPC Gross'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setParetoEnergyAxis('ecpc_inc')}
                            title={isIt ? 'Asse X = ECPC Incrementale (baseline sottratta) per risposta corretta' : 'X-Axis = ECPC Incremental (baseline subtracted) per correct answer'}
                            className={`px-2 py-1 rounded-md font-semibold transition-colors ${
                              paretoEnergyAxis === 'ecpc_inc'
                                ? 'bg-teal-500/20 text-teal-300 border border-teal-500/40'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {isIt ? 'ECPC Inc.' : 'ECPC Inc.'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setParetoEnergyAxis('mean')}
                            title={isIt ? 'Asse X = Energia media per singolo tentativo completato' : 'X-Axis = Mean energy per completed attempt'}
                            className={`px-2 py-1 rounded-md font-semibold transition-colors ${
                              paretoEnergyAxis === 'mean'
                                ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {isIt ? 'Media / Tentativo' : 'Mean / Attempt'}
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
                      title={isIt ? 'Clicca per ingrandire il grafico in un pop-up' : 'Click to enlarge chart in pop-up'}
                      className="group bg-slate-900/70 border border-slate-800 hover:border-emerald-500/60 rounded-xl p-3.5 space-y-2 cursor-zoom-in transition-all"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono">
                        <span className="text-emerald-300 font-bold">
                          {activePartition.executionTarget} • {formatDomainLabel(activePartition.domain, lang)} •{' '}
                          {formatMethodLabel(activePartition.energyMethod, lang)}
                        </span>
                        <span className="inline-flex items-center gap-1 text-slate-400 group-hover:text-emerald-300 transition-colors">
                          <ZoomIn className="w-3.5 h-3.5" />
                          {isIt ? 'Clicca per ingrandire' : 'Click to enlarge'}
                        </span>
                      </div>

                      {renderParetoChartSvg(activePartition, false)}

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-slate-400 pt-1 border-t border-slate-800/70">
                        <div className="flex items-center gap-3">
                          <span className="inline-flex items-center gap-1 text-emerald-300">
                            <span className="w-2 h-2 rounded-full bg-emerald-500 inline-block" />
                            {isIt ? 'Frontiera di Pareto' : 'Pareto Frontier'}
                          </span>
                          <span className="inline-flex items-center gap-1 text-slate-400">
                            <span className="w-2 h-2 rounded-full bg-slate-500 inline-block" />
                            {isIt ? 'Dominato' : 'Dominated'}
                          </span>
                        </div>
                        <span>
                          {isIt ? 'In alto a sinistra = migliore' : 'Top-left = optimal'}
                        </span>
                      </div>

                      {activePartition.candidates.every(c => {
                        if (c.accuracyScored == null) return true;
                        if (paretoEnergyAxis === 'mean') {
                          const v = c.meanEnergyPerAttemptJ ?? c.ecpcIncrementalJ;
                          return v == null || !Number.isFinite(v) || v <= 0;
                        }
                        if (paretoEnergyAxis === 'ecpc_inc') {
                          return c.ecpcIncrementalJ == null || !Number.isFinite(c.ecpcIncrementalJ) || c.ecpcIncrementalJ <= 0;
                        }
                        return c.energyPerCorrectJ == null || !Number.isFinite(c.energyPerCorrectJ);
                      }) && (
                        <p className="text-[10px] font-mono text-amber-300/90">
                          {isIt
                            ? 'Nessun punto plottabile su questo asse (accuratezza 0%/non valutata o energia non disponibile): prova a cambiare asse o partizione.'
                            : 'No plottable points on this axis (0%/unscored accuracy or energy unavailable): try switching axis or partition.'}
                        </p>
                      )}
                    </div>
                  </div>

                  {mudilabAggregates.length > 0 && (
                    <MudilabParetoChart aggregates={mudilabAggregates} lang={lang} />
                  )}

                  {/* Full Comparison Table */}
                  <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-xs font-bold uppercase tracking-wider text-slate-200 flex items-center gap-1.5">
                        <Award className="w-4 h-4 text-emerald-400" />
                        {isIt
                          ? 'Tabella di Confronto Modelli & Strategie'
                          : 'Model & Strategy Comparison Table'}
                      </h4>
                      <span className="text-[10px] font-mono text-slate-400">
                        {rankedCandidates.length} {rankedCandidates.length === 1 ? (isIt ? 'configurazione' : 'configuration') : (isIt ? 'configurazioni' : 'configurations')}
                      </span>
                    </div>

                    <div className="overflow-x-auto border border-slate-800 rounded-xl">
                      <table className="w-full text-left text-xs tabular-nums">
                        <thead className="bg-slate-950 text-[10px] uppercase text-slate-400 border-b border-slate-800">
                          <tr>
                            <th className="px-2.5 py-2">#</th>
                            <th className="px-2.5 py-2">{isIt ? 'Modello / Strategia' : 'Model / Strategy'}</th>
                            <th className="px-2.5 py-2" title={isIt ? 'Accuratezza su risposte valutate + IC 95% Wilson ed errori operativi su tutti i tentativi' : 'Scored accuracy + 95% Wilson CI and operational errors across all attempts'}>
                              {isIt ? 'Accuratezza (Valutate)' : 'Accuracy (Scored)'}
                            </th>
                            <th className="px-2.5 py-2" title={isIt ? 'Media per singolo tentativo misurato (Lorda e Incrementale)' : 'Mean energy per measured attempt (Gross and Incremental)'}>
                              {isIt ? 'Media / Tentativo' : 'Mean / Attempt'}
                            </th>
                            <th className="px-2.5 py-2" title={isIt ? 'Costo energetico complessivo di tutti i tentativi misurati diviso le risposte corrette' : 'Total measured energy across all attempts divided by correct answers'}>
                              ECPC
                            </th>
                            <th className="px-2.5 py-2" title={isIt ? 'Energia media delle sole risposte corrette (distinta dall’ECPC su tutti i tentativi)' : 'Mean energy of correct answers only (distinct from all-attempt ECPC)'}>
                              {isIt ? 'Solo Corrette' : 'Correct Only'}
                            </th>
                            <th className="px-2.5 py-2" title={isIt ? 'Joule per token di output generato (basi Lorda e Incrementale mai mescolate)' : 'Joules per output token (Gross and Incremental bases never mixed)'}>
                              {isIt ? 'J / Token Output' : 'J / Output Token'}
                            </th>
                            <th className="px-2.5 py-2">
                              {isIt ? 'Throughput & Latenza' : 'Speed & Latency'}
                            </th>
                            <th className="px-2.5 py-2" title={isIt ? 'Esecuzioni con misura energetica utilizzabile / tentativi totali' : 'Runs with usable energy measurement / total attempts'}>
                              {isIt ? 'Copertura' : 'Coverage'}
                            </th>
                            <th className="px-2.5 py-2">
                              {isIt ? 'Qualità & Provenienza' : 'Quality & Provenance'}
                            </th>
                            <th
                              className="px-2.5 py-2"
                              title={isIt
                                ? 'Frontiera di Pareto: insieme delle configurazioni non dominate (nessun altro modello nella stessa partizione omogenea ottiene accuratezza maggiore o uguale con consumo inferiore o uguale)'
                                : 'Pareto Frontier: non-dominated configurations (no other model in the same homogeneous partition achieves higher/equal accuracy at lower/equal energy)'}
                            >
                              {isIt ? 'Frontiera di Pareto' : 'Pareto Frontier'}
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70 font-mono">
                          {rankedCandidates.map((c, idx) => {
                            const extra = candidateStatsMap.get(c.id);
                            const acc = extra?.accuracyScored ?? c.accuracyScored;
                            const hasCi = extra?.ci95 && extra.ci95.length === 2;
                            const covPct =
                              extra?.measuredEnergyCoverage !== null && extra?.measuredEnergyCoverage !== undefined
                                ? `${(extra.measuredEnergyCoverage * 100).toFixed(0)}%`
                                : c.coverage !== null && c.coverage !== undefined
                                  ? `${(c.coverage * 100).toFixed(0)}%`
                                  : null;
                            return (
                              <tr
                                key={c.id}
                                className={c.isOnFrontier ? 'bg-emerald-950/20' : 'bg-slate-950/40'}
                              >
                                <td className="px-2.5 py-2 font-bold text-slate-300">{idx + 1}°</td>
                                <td className="px-2.5 py-2 font-sans font-bold text-white">
                                  <div>{c.label}</div>
                                  <span className="text-[10px] font-mono font-normal text-slate-400">
                                    {extra?.energyDomainLabel || formatDomainLabel(c.domain, lang)}
                                  </span>
                                </td>
                                <td className="px-2.5 py-2 text-teal-300">
                                  <span className="font-bold">
                                    {acc !== null ? `${(acc * 100).toFixed(1)}%` : '—'}
                                  </span>
                                  {extra && extra.scoredCount !== null && extra.correctCount !== null && (
                                    <span className="text-slate-400 text-[10px] ml-1">
                                      ({extra.correctCount}/{extra.scoredCount})
                                    </span>
                                  )}
                                  {hasCi ? (
                                    <span className="text-slate-500 text-[10px] block">
                                      IC95 [{(extra!.ci95![0] * 100).toFixed(0)}%, {(extra!.ci95![1] * 100).toFixed(0)}%]
                                    </span>
                                  ) : (
                                    <span className="text-slate-500 text-[10px] block">
                                      {isIt ? 'IC95: non disp.' : 'CI95: unavail.'}
                                    </span>
                                  )}
                                  {extra && extra.failedBeforeInferenceCount !== null && extra.failedBeforeInferenceCount > 0 && (
                                    <span className="text-rose-400 text-[10px] block">
                                      {isIt ? 'Err. op.:' : 'Op. err:'} {extra.failedBeforeInferenceCount}/{extra.totalAttempts}
                                    </span>
                                  )}
                                </td>
                                <td className="px-2.5 py-2">
                                  <span className="text-rose-300 block">
                                    {isIt ? 'L:' : 'G:'} {formatJ(extra?.meanGrossEnergyJ ?? c.meanEnergyPerAttemptJ)}
                                  </span>
                                  <span className="text-emerald-300 text-[10px] block">
                                    {isIt ? 'I:' : 'I:'} {formatJ(extra?.meanIncrementalEnergyJ)}
                                  </span>
                                </td>
                                <td className="px-2.5 py-2">
                                  <span className="text-rose-300 font-bold block">
                                    {isIt ? 'L:' : 'G:'} {formatJ(extra?.ecpcGrossJ ?? c.ecpcGrossJ)}
                                  </span>
                                  <span className="text-emerald-300 text-[10px] block">
                                    {isIt ? 'I:' : 'I:'} {formatJ(extra?.ecpcIncrementalJ ?? c.ecpcIncrementalJ)}
                                  </span>
                                </td>
                                <td className="px-2.5 py-2">
                                  <span className="text-slate-200 block">
                                    {isIt ? 'L:' : 'G:'} {formatJ(extra?.correctOnlyMeanGrossJ)}
                                  </span>
                                  <span className="text-slate-400 text-[10px] block">
                                    {isIt ? 'I:' : 'I:'} {formatJ(extra?.correctOnlyMeanIncrementalJ)}
                                  </span>
                                </td>
                                <td className="px-2.5 py-2">
                                  <span className="text-cyan-300 block">
                                    {extra?.grossJPerOutputToken !== null && extra?.grossJPerOutputToken !== undefined
                                      ? `${extra.grossJPerOutputToken.toFixed(4)} (${isIt ? 'Lordo' : 'Gross'})`
                                      : '—'}
                                  </span>
                                  <span className="text-teal-300/90 text-[10px] block">
                                    {extra?.incrementalJPerOutputToken !== null && extra?.incrementalJPerOutputToken !== undefined
                                      ? `${extra.incrementalJPerOutputToken.toFixed(4)} (${isIt ? 'Inc.' : 'Inc.'})`
                                      : '—'}
                                  </span>
                                </td>
                                <td className="px-2.5 py-2 text-slate-300">
                                  <span className="block">
                                    {extra?.meanTps !== null && extra?.meanTps !== undefined ? `${extra.meanTps} tok/s` : '—'}
                                  </span>
                                  <span className="text-slate-400 text-[10px] block">
                                    {isIt ? 'Med:' : 'Mean:'} {formatLatencyMsOrS(extra?.meanLatencyMs)}
                                  </span>
                                  {(extra?.medianLatencyMs !== null || extra?.p95LatencyMs !== null) && (
                                    <span className="text-slate-500 text-[9px] block">
                                      P50 {formatLatencyMsOrS(extra?.medianLatencyMs)} · P95 {formatLatencyMsOrS(extra?.p95LatencyMs)}
                                    </span>
                                  )}
                                </td>
                                <td className="px-2.5 py-2 text-slate-300">
                                  {extra && extra.measuredEnergyCount !== null && extra.totalAttempts !== null ? (
                                    <span>
                                      {extra.measuredEnergyCount}/{extra.totalAttempts}
                                      {covPct && <span className="text-slate-400 text-[10px] block">({covPct})</span>}
                                    </span>
                                  ) : covPct ? (
                                    <span>{covPct}</span>
                                  ) : (
                                    '—'
                                  )}
                                </td>
                                <td className="px-2.5 py-2">
                                  {extra ? (
                                    <div className="space-y-1">
                                      <span className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-bold border ${extra.qualityPillClass}`}>
                                        {extra.qualityLabel}
                                      </span>
                                      <span className="text-[10px] text-slate-300 block font-sans">
                                        {extra.provenanceLabel}
                                      </span>
                                    </div>
                                  ) : (
                                    '—'
                                  )}
                                </td>
                                <td className="px-2.5 py-2">
                                  {c.isOnFrontier ? (
                                    <span
                                      className="text-emerald-400 font-bold"
                                      title={isIt ? 'Modello non dominato nella partizione omogenea' : 'Non-dominated model in homogeneous partition'}
                                    >
                                      {isIt ? 'Sulla frontiera' : 'On frontier'}
                                    </span>
                                  ) : c.paretoExclusionReason === 'not_scored' ? (
                                    <span className="text-amber-300 text-[10px]">
                                      {isIt ? 'Non valutato' : 'Not scored'}
                                    </span>
                                  ) : c.paretoExclusionReason ? (
                                    <span className="text-slate-500 text-[10px]">
                                      {isIt ? 'Escluso' : 'Excluded'}
                                    </span>
                                  ) : (
                                    <span className="text-slate-400 text-[10px]">
                                      {isIt ? 'Dominato' : 'Dominated'}
                                    </span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </section>
              )}

              {/* ===================================================================== */}
              {/* LIVELLO 3 – DIAGNOSTICA DETTAGLIATA (ESPANDIBILE)                     */}
              {/* ===================================================================== */}
              {runs.length > 0 && (
                <section className="bg-slate-950/70 border border-slate-800 rounded-xl p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <span className="text-[10px] font-mono uppercase tracking-wider text-teal-400 block">
                        {isIt ? 'Livello 3 · Diagnostica dettagliata (espandibile)' : 'Level 3 · Detailed Diagnostics (collapsible)'}
                      </span>
                      <h4 className="text-xs font-bold uppercase tracking-wider text-slate-200 flex items-center gap-1.5 mt-0.5">
                        <Activity className="w-4 h-4 text-teal-400" />
                        {isIt ? `Dettaglio per singola esecuzione (${runs.length})` : `Per-Run Diagnostics & Telemetry (${runs.length})`}
                      </h4>
                    </div>

                    <button
                      type="button"
                      onClick={() => setShowDiagnostics((v) => !v)}
                      aria-expanded={showDiagnostics}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-200 transition-colors"
                    >
                      {showDiagnostics ? (
                        <>
                          <ChevronUp className="w-4 h-4 text-teal-400" />
                          {isIt ? 'Comprimi diagnostica' : 'Hide diagnostics'}
                        </>
                      ) : (
                        <>
                          <ChevronDown className="w-4 h-4 text-teal-400" />
                          {isIt ? `Espandi diagnostica (${runs.length} esecuzioni)` : `Expand diagnostics (${runs.length} runs)`}
                        </>
                      )}
                    </button>
                  </div>

                  {showDiagnostics && (
                    <div className="space-y-3 pt-2 border-t border-slate-800/80">
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
                        {([
                          ['all', isIt ? `Tutte (${runs.length})` : `All (${runs.length})`],
                          ['completed', isIt ? 'Completate' : 'Completed'],
                          ['errors', isIt ? 'Errori operativi' : 'Operational errors'],
                          ['correct', isIt ? 'Corrette' : 'Correct']
                        ] as const).map(([key, lbl]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => setDiagnosticsFilter(key)}
                            className={`px-2.5 py-1 rounded-lg border transition-colors ${
                              diagnosticsFilter === key
                                ? 'bg-teal-500/20 text-teal-300 border-teal-500/40 font-bold'
                                : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-200'
                            }`}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>

                      <div className="space-y-3 max-h-[900px] overflow-y-auto pr-1">
                        {filteredDiagnosticsRuns.map((r, i) => {
                          const rawStatus = resolveEffectiveRunQualityStatus(r);
                          const statusDesc = getQualityDisplayDescriptor(rawStatus, lang, {
                            domain: r._energyDomain,
                            method: r._energyMethod,
                            isSimulated: r.isSimulated
                          });
                          const visibleReasons = filterUiQualityReasons(r.qualityMetrics?.reasons);
                          const isFailedOp = r._executionStatus === 'FAILED_BEFORE_INFERENCE';
                          const derived =
                            !isFailedOp && r._scoringStatus === 'SCORED' && r.evaluation
                              ? computeEcpcMetrics({
                                  totalJoules: r.totalJoules ?? r.grossEnergy?.joules ?? null,
                                  incrementalJoules: r.incrementalJoules,
                                  isCorrect: r.evaluation.isCorrect,
                                  completionTokens: r._completionTokensNullable ?? 0
                                })
                              : {
                                  ecpcJ: null,
                                  ecpcGrossJ: null,
                                  ecpcIncrementalJ: null,
                                  energyPerOutputTokenCorrectResponsesJ: null,
                                  grossJPerOutputToken: null,
                                  incrementalJPerOutputToken: null,
                                  energyPerOutputTokenBasis: null
                                };
                          const evCompat = r.evaluation as (Record<string, unknown> | undefined);
                          const ecpcGrossVal = r.evaluation?.ecpcGrossJ ?? r.evaluation?.ecpcJ ?? derived.ecpcGrossJ;
                          const ecpcIncVal = r.evaluation?.ecpcIncrementalJ ?? derived.ecpcIncrementalJ;
                          const grossTokVal = derived.grossJPerOutputToken;
                          const incTokVal = derived.incrementalJPerOutputToken;
                          const overlapVal =
                            r.evaluation?.lexicalOverlapScore ??
                            (evCompat?.semanticSimilarityScore as number | null | undefined);
                          const grossVal = r.totalJoules ?? r.grossEnergy?.joules ?? null;

                          return (
                            <div key={r.id || r.runId || i} className="bg-slate-900/70 border border-slate-800 rounded-xl p-4 space-y-3 text-xs">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span
                                    className={`px-2 py-0.5 rounded font-bold border text-[10px] whitespace-nowrap shrink-0 ${
                                      isFailedOp
                                        ? 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                                        : r._executionStatus === 'PARTIAL'
                                          ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                                          : 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40'
                                    }`}
                                  >
                                    {r._executionStatus}
                                  </span>
                                  <span
                                    className={`px-2 py-0.5 rounded font-bold border text-[10px] whitespace-nowrap shrink-0 ${
                                      r._scoringStatus === 'SCORED'
                                        ? 'bg-teal-500/15 text-teal-300 border-teal-500/40'
                                        : 'bg-slate-800 text-slate-300 border-slate-700'
                                    }`}
                                  >
                                    {r._scoringStatus}
                                  </span>
                                  <span className={`px-2 py-0.5 rounded font-bold border text-[10px] whitespace-nowrap shrink-0 ${statusDesc.pillClass}`}>
                                    {statusDesc.qualityLabel}
                                  </span>
                                  <span className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950 text-slate-300 font-semibold text-[10px] whitespace-nowrap shrink-0">
                                    {statusDesc.provenanceLabel}
                                  </span>
                                  <span className="text-[10px] font-mono text-slate-400">
                                    {formatDomainLabel(r._energyDomain, lang)} · {formatMethodLabel(r._energyMethod, lang)}
                                  </span>
                                  <span className="font-bold text-white">{r.modelName || r.modelTag}</span>
                                </div>
                                <span className="font-mono text-[10px] text-slate-400">{r.runId || r.id}</span>
                              </div>

                              {isFailedOp && (
                                <div className="bg-rose-950/40 border border-rose-500/30 rounded-lg px-3 py-2 flex items-start gap-2 text-[11px] font-mono text-rose-200">
                                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                                  <div>
                                    <span className="font-bold block">
                                      {isIt
                                        ? 'Errore operativo prima dell’inferenza (esclusa dalle medie energetiche e dal denominatore dell’accuratezza)'
                                        : 'Operational failure before inference (excluded from energy means and accuracy denominator)'}
                                    </span>
                                    <span className="text-rose-300/90">{r._errorReason}</span>
                                  </div>
                                </div>
                              )}

                              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 font-mono text-[11px] tabular-nums">
                                {/* Energia Totale (Lorda) */}
                                <div className="bg-slate-950 p-2 rounded-lg border border-slate-800">
                                  <span className="text-slate-400 block text-[10px]">
                                    {isIt ? 'Energia Lorda' : 'Gross Energy'}
                                  </span>
                                  <span className="text-rose-400 font-bold block">
                                    {grossVal !== null ? `${Number(grossVal).toFixed(2)} J` : (isIt ? 'Non disponibile' : 'Unavailable')}
                                  </span>
                                  {r.cloudModelledEnergy?.tier && (
                                    <span className="text-[9px] text-purple-300 block">{r.cloudModelledEnergy.tier}</span>
                                  )}
                                  {r.cloudModelledEnergy?.itEnergyJ !== null && r.cloudModelledEnergy?.itEnergyJ !== undefined && (
                                    <span className="text-[9px] text-slate-400 block">
                                      IT {Number(r.cloudModelledEnergy.itEnergyJ).toFixed(2)} J + PUE {Number(r.cloudModelledEnergy.pueOverheadJ ?? 0).toFixed(2)} J
                                    </span>
                                  )}
                                  {r.cloudTiming?.ttftE2eMs !== null && r.cloudTiming?.ttftE2eMs !== undefined && (
                                    <span className="text-[9px] text-cyan-300 block">TTFT: {r.cloudTiming.ttftE2eMs} ms</span>
                                  )}
                                </div>

                                {/* Energia incrementale (baseline sottratta) */}
                                <div className="bg-slate-950 p-2 rounded-lg border border-slate-800">
                                  <span className="text-slate-400 block text-[10px]">
                                    {isIt ? 'Energia incrementale (baseline sottratta)' : 'Incremental energy (baseline subtracted)'}
                                  </span>
                                  <span className="text-emerald-400 font-bold block">
                                    {r.incrementalJoules !== null && r.incrementalJoules !== undefined
                                      ? `${Number(r.incrementalJoules).toFixed(2)} J`
                                      : '—'}
                                  </span>
                                  {(r._baselinePowerW !== null || r.qualityMetrics?.cvPercent !== null || r.qualityMetrics?.driftPercent !== null) && (
                                    <span className="text-[9px] text-slate-400 block mt-0.5">
                                      {r._baselinePowerW !== null ? `Base ${r._baselinePowerW.toFixed(1)}W` : ''}
                                      {r.qualityMetrics?.cvPercent != null ? ` · CV ${r.qualityMetrics.cvPercent.toFixed(1)}%` : ''}
                                      {r.qualityMetrics?.driftPercent != null ? ` · Drift ${r.qualityMetrics.driftPercent.toFixed(1)}%` : ''}
                                    </span>
                                  )}
                                </div>

                                {/* Energia rete WAN stimata */}
                                <div className="bg-slate-950 p-2 rounded-lg border border-slate-800">
                                  <span className="text-slate-400 block text-[10px]">
                                    {isIt ? 'Energia rete WAN stimata' : 'Estimated WAN network energy'}
                                  </span>
                                  {r.networkEnergy?.joules !== null && r.networkEnergy?.joules !== undefined ? (
                                    <div className="space-y-0.5">
                                      <span className="text-teal-300 font-bold block">{r.networkEnergy.joules} J</span>
                                      <span className="text-[9px] text-amber-300 block">
                                        {isIt ? 'Modello analitico (non sensore HW)' : 'Analytical model (non-HW)'}
                                      </span>
                                    </div>
                                  ) : (
                                    <span className="text-slate-500 font-bold block">—</span>
                                  )}
                                </div>

                                {/* Tokens & Velocità */}
                                <div className="bg-slate-950 p-2 rounded-lg border border-slate-800">
                                  <span className="text-slate-400 block text-[10px]">
                                    {isIt ? 'Token & Throughput' : 'Tokens & Throughput'}
                                  </span>
                                  <span className="text-white font-bold block text-[11px]">
                                    In: {r._promptTokensNullable ?? '—'} | Out: {r._completionTokensNullable ?? '—'}
                                  </span>
                                  <span className="text-slate-300 text-[10px] block">
                                    {r._tps !== null ? `${r._tps} tok/s` : '—'} | {formatLatencyMsOrS(r._latencyMs)}
                                  </span>
                                  <span className="text-slate-400 text-[10px] block">
                                    {isIt ? 'Lordo J/tok tot:' : 'Gross J/tot tok:'}{' '}
                                    {r.joulesPerTotalToken != null ? r.joulesPerTotalToken.toFixed(4) : '—'}
                                  </span>
                                </div>

                                {/* Valutazione */}
                                <div className="bg-slate-950 p-2 rounded-lg border border-slate-800">
                                  <span className="text-slate-400 block text-[10px]">
                                    {isIt ? 'Valutazione & Correttezza' : 'Scoring & Correctness'}
                                  </span>
                                  {r._scoringStatus === 'SCORED' && r.evaluation ? (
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
                                    <span className="font-bold text-slate-400">
                                      {isIt ? 'Non valutata (NOT_SCORED)' : 'NOT_SCORED'}
                                    </span>
                                  )}
                                </div>

                                {/* ECPC & J/Token Output */}
                                <div className="bg-slate-950 p-2 rounded-lg border border-slate-800">
                                  <span className="text-slate-400 block text-[10px]">
                                    {isIt ? 'ECPC & J/Token Output' : 'ECPC & J/Output Token'}
                                  </span>
                                  <span className="text-rose-300 font-bold block">
                                    {isIt ? 'ECPC Lordo:' : 'ECPC Gross:'}{' '}
                                    {ecpcGrossVal !== null && ecpcGrossVal !== undefined ? `${Number(ecpcGrossVal).toFixed(2)} J` : '—'}
                                  </span>
                                  <span className="text-emerald-300 text-[10px] block">
                                    {isIt ? 'ECPC Inc.:' : 'ECPC Inc.:'}{' '}
                                    {ecpcIncVal !== null && ecpcIncVal !== undefined ? `${Number(ecpcIncVal).toFixed(2)} J` : '—'}
                                  </span>
                                  <span className="text-cyan-300 text-[10px] block">
                                    {isIt ? 'Lordo J/tok out:' : 'Gross J/out tok:'}{' '}
                                    {grossTokVal !== null ? grossTokVal.toFixed(4) : '—'}
                                  </span>
                                  {incTokVal !== null && (
                                    <span className="text-teal-300 text-[10px] block">
                                      {isIt ? 'Inc J/tok out:' : 'Inc J/out tok:'} {incTokVal.toFixed(4)}
                                    </span>
                                  )}
                                </div>
                              </div>

                              {/* Metrology details row */}
                              {(r._baselineUncertaintyW !== null ||
                                r._preMedianW !== null ||
                                r._postMedianW !== null ||
                                r.qualityMetrics?.snr != null ||
                                r.qualityMetrics?.gateThresholds) && (
                                <div className="bg-slate-950/60 border border-slate-800/80 rounded-lg px-3 py-1.5 text-[10px] font-mono text-slate-400 flex flex-wrap gap-x-4 gap-y-1">
                                  {r._preMedianW !== null && <span>Pre baseline: {r._preMedianW.toFixed(2)} W</span>}
                                  {r._postMedianW !== null && <span>Post baseline: {r._postMedianW.toFixed(2)} W</span>}
                                  {r._baselineUncertaintyW !== null && <span>Incertezza baseline: ±{r._baselineUncertaintyW.toFixed(2)} W</span>}
                                  {r._postCvPct !== null && <span>Post CV: {r._postCvPct.toFixed(1)}%</span>}
                                  {r.qualityMetrics?.snr != null && <span>SNR: {r.qualityMetrics.snr.toFixed(2)}</span>}
                                  {r.qualityMetrics?.gateThresholds && (
                                    <span>
                                      Gate: {r.qualityMetrics.gateThresholds.preset} (CV≤{r.qualityMetrics.gateThresholds.validMaxCvPercent}% / Drift≤{r.qualityMetrics.gateThresholds.validMaxDriftPercent}%)
                                    </span>
                                  )}
                                </div>
                              )}

                              {(() => {
                                const rx = r as any;
                                const pText = r.promptText || rx.prompt_id || rx.prompt || '—';
                                const rText = r.responseSnippet || rx.response_text || rx.response || '—';
                                const tText = rx.thinkingText || rx.thinking_text;
                                const ev = rx.evaluation;
                                const noteStr = rx.correctness_note || ev?.note || '';
                                const match = String(noteStr).match(/expected=([^,\s]+)/i);
                                const expectedText = match ? match[1] : (rx.expected_output || rx.expectedGroundTruth || rx.expectedAnswer || null);
                                return (
                                  <div className="space-y-2 mt-2">
                                    <div className="bg-slate-950/90 p-3 rounded-lg border border-slate-800 space-y-1">
                                      <div className="text-[10px] font-bold uppercase tracking-wider text-teal-400 flex items-center justify-between">
                                        <span>Prompt / Task ID: {rx.taskId || '—'}</span>
                                        <span className="text-[9px] font-mono text-slate-400">Tokens In: {r._promptTokensNullable ?? '—'}</span>
                                      </div>
                                      <p className="text-[11px] font-mono text-slate-200 whitespace-pre-wrap break-words">{pText}</p>
                                    </div>

                                    <div className="bg-slate-950/90 p-3 rounded-lg border border-slate-800 space-y-1">
                                      <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 flex items-center justify-between">
                                        <span>
                                          {isIt ? 'Risposta del modello' : 'Model Response'}{' '}
                                          {expectedText && (
                                            <span className="text-amber-300 font-normal lowercase">
                                              ({isIt ? 'attesa:' : 'expected:'} {expectedText})
                                            </span>
                                          )}
                                        </span>
                                        <span className="text-[9px] font-mono text-slate-400">
                                          Tokens Out: {r._completionTokensNullable ?? '—'} | {isIt ? 'Latenza:' : 'Latency:'} {formatLatencyMsOrS(r._latencyMs)}
                                        </span>
                                      </div>
                                      <p className="text-[11px] font-mono text-slate-300 whitespace-pre-wrap break-words max-h-56 overflow-y-auto">{rText}</p>
                                      {tText && (
                                        <details className="text-[10px] font-mono text-slate-400 mt-1 border-t border-slate-800 pt-1">
                                          <summary className="cursor-pointer text-amber-300 font-bold">
                                            {isIt ? 'Mostra ragionamento (Chain-of-Thought)' : 'Show Thinking / Chain-of-Thought'}
                                          </summary>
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
                </section>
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
                {isIt ? 'Seleziona un file o carica un risultato' : 'Select a saved file or load a local result'}
              </h3>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                {isIt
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
          aria-label={isIt ? 'Grafico di Pareto Ingrandito' : 'Enlarged Pareto Chart'}
        >
          <div
            className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl max-w-5xl w-full max-h-[92vh] overflow-y-auto p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800 pb-3">
              <div>
                <div className="text-[10px] font-mono uppercase tracking-wider text-emerald-400">
                  {activePartition.executionTarget} • {formatDomainLabel(activePartition.domain, lang)} •{' '}
                  {formatMethodLabel(activePartition.energyMethod, lang)}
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
                    aria-label={isIt ? 'Seleziona partizione test' : 'Select test partition'}
                    className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-200 focus:outline-none focus:border-emerald-500"
                  >
                    {paretoPartitions.map(p => (
                      <option key={p.partitionKey} value={p.partitionKey}>
                        {p.executionTarget} • {formatDomainLabel(p.domain, lang)} ({formatMethodLabel(p.energyMethod, lang)})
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
                    {isIt ? 'ECPC Lordo' : 'ECPC Gross'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setParetoEnergyAxis('ecpc_inc')}
                    className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${
                      paretoEnergyAxis === 'ecpc_inc'
                        ? 'bg-teal-500/20 text-teal-300 border border-teal-500/40'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {isIt ? 'ECPC Inc.' : 'ECPC Inc.'}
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
                    {isIt ? 'Media / Tentativo' : 'Mean / Attempt'}
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setIsParetoModalOpen(false)}
                  aria-label={isIt ? 'Chiudi pop-up' : 'Close pop-up'}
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
                    {isIt ? 'Frontiera di Pareto' : 'Pareto Frontier'}
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-slate-400">
                    <span className="w-2.5 h-2.5 rounded-full bg-slate-500 inline-block" />
                    {isIt ? 'Dominato' : 'Dominated'}
                  </span>
                </div>
                <span>
                  {isIt ? 'In alto a sinistra = migliore (alta accuratezza, bassa energia)' : 'Top-left = optimal (high accuracy, low energy)'}
                </span>
              </div>
            </div>

            <div className="overflow-x-auto border border-slate-800 rounded-xl">
              <table className="w-full text-left text-xs tabular-nums">
                <thead className="bg-slate-950 text-[10px] uppercase text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="px-3 py-2">{isIt ? 'Modello' : 'Model'}</th>
                    <th className="px-3 py-2">{isIt ? 'Accuratezza (valutate)' : 'Scored Accuracy'}</th>
                    <th className="px-3 py-2">
                      {paretoEnergyAxis === 'mean'
                        ? (isIt ? 'Energia Media (J)' : 'Mean Energy (J)')
                        : paretoEnergyAxis === 'ecpc_inc'
                          ? (isIt ? 'ECPC Incrementale (J/corretta)' : 'ECPC Incremental (J/correct)')
                          : (isIt ? 'ECPC Lordo (J/corretta)' : 'ECPC Gross (J/correct)')}
                    </th>
                    <th className="px-3 py-2">{isIt ? 'Copertura' : 'Coverage'}</th>
                    <th className="px-3 py-2">{isIt ? 'Frontiera di Pareto' : 'Pareto Frontier'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 font-mono">
                  {activePartition.candidates.map((c) => {
                    const val =
                      paretoEnergyAxis === 'mean'
                        ? (c.meanEnergyPerAttemptJ ?? c.ecpcIncrementalJ)
                        : paretoEnergyAxis === 'ecpc_inc'
                          ? c.ecpcIncrementalJ
                          : c.energyPerCorrectJ;
                    return (
                      <tr key={c.id} className="bg-slate-950/40">
                        <td className="px-3 py-2 font-sans font-bold text-white">{c.label}</td>
                        <td className="px-3 py-2 text-teal-300">
                          {c.accuracyScored !== null ? `${(c.accuracyScored * 100).toFixed(1)}%` : '—'}
                        </td>
                        <td className="px-3 py-2 text-emerald-300 font-bold">
                          {val !== null && val !== undefined && Number.isFinite(val)
                            ? `${val.toFixed(2)} J`
                            : (isIt ? 'Non disponibile' : 'Unavailable')}
                        </td>
                        <td className="px-3 py-2 text-slate-300">
                          {c.coverage !== null && c.coverage !== undefined ? `${(c.coverage * 100).toFixed(0)}%` : '—'}
                        </td>
                        <td className="px-3 py-2">
                          {c.isOnFrontier ? (
                            <span className="text-emerald-400 font-bold">{isIt ? 'Sulla frontiera' : 'On frontier'}</span>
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
    </div>
  );
};
