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
  Sparkles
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
import {
  buildStandaloneHtmlReport,
  exportCanonicalRunsToCsv,
  mapRawStatusToUiBadge,
  normalizeRawQualityStatus,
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
      } else if (file.name.endsWith('.json')) {
        const parsed = JSON.parse(text);
        setLoadedPayload({ title: file.name, ...parsed });
        setSelectedSummary(null);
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
    const gross = r.gross_energy_j ?? r.totalJoules ?? r.grossEnergy?.joules ?? null;
    const inc = r.net_or_modelled_energy_j ?? r.incrementalJoules ?? null;
    const compTok = r.completion_tokens ?? r.completionTokens ?? r.tokens ?? 0;
    const promptTok = r.prompt_tokens ?? r.promptTokens ?? 0;
    const totTok = r.total_tokens ?? r.totalTokens ?? (compTok + promptTok);
    const respText = r.response_text ?? r.responseSnippet ?? r.response ?? '';
    const promptTxt = r.promptText ?? r.prompt_id ?? r.prompt ?? '';
    const rawStat = r.quality_raw_status ?? r.quality_verdict ?? r.rawStatus ?? r.qualityStatus ?? 'VALID';
    const model = r.model_name ?? r.modelName ?? r.modelTag ?? 'unknown-model';
    const lat = r.latency_s ?? ((r.latencyMs ?? 0) / 1000);
    const tps = lat > 0 ? totTok / lat : 0;

    return {
      ...r,
      id: r.id || r.runId || `run_${Math.random().toString(36).substring(2, 9)}`,
      modelName: model,
      modelTag: model,
      sourceMode: r.sourceMode || r.target_type || 'local_ollama',
      totalJoules: gross,
      grossEnergy: r.grossEnergy || (gross !== null ? { joules: gross, basis: 'gross_cpu_package', method: r.energy_method || 'emi-counter', domain: r.energy_domain || 'cpu_package' } : undefined),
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
      rawStatus: rawStat,
      qualityStatus: rawStat,
      qualityBadge: r.qualityBadge || (String(rawStat).toUpperCase() === 'VALID' ? 'VALID' : 'UNAVAILABLE'),
      evaluation: r.evaluation || (typeof r.auto_correct === 'boolean'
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

  const paretoPartitions: ParetoPartitionGroup[] = useMemo(() => {
    if (candidates.length > 0) {
      return computePartitionedParetoFrontiers(
        candidates.map((c, idx) => ({
          id: String(c.id || `cand-${idx}`),
          label: String(c.label || c.modelName || c.id || `Candidate ${idx + 1}`),
          executionTarget: (c.executionTarget === 'cloud_model' ? 'cloud_model' : 'local_ollama') as ExecutionTarget,
          datasetId: String(c.datasetId || loadedPayload?.suiteName || loadedPayload?.title || 'loaded-report'),
          datasetRevision: String(c.datasetRevision || '1.0.0'),
          split: String(c.split || 'suite'),
          scorerId: String(c.scorerId || 'deterministic-schema-suite'),
          scorerVersion: String(c.scorerVersion || '1.0.0'),
          energyMethod: String(c.energyMethod || 'measured'),
          evaluationLayer: (c.evaluationLayer || 'L2_deterministic') as MaefParetoEvaluationLayer,
          judgeCalibrationStatus: c.judgeCalibrationStatus ?? null,
          accuracyScored: typeof c.accuracyScored === 'number' ? c.accuracyScored : 0,
          coverage: typeof c.coverage === 'number' ? c.coverage : 1,
          energyPerCorrectJ:
            paretoEnergyAxis === 'mean'
              ? (typeof c.meanEnergyPerAttemptJ === 'number' ? c.meanEnergyPerAttemptJ : null)
              : (typeof c.ecpcGrossJ === 'number'
                  ? c.ecpcGrossJ
                  : typeof c.energyPerCorrectJ === 'number'
                    ? c.energyPerCorrectJ
                    : null),
          ecpcGrossJ: typeof c.ecpcGrossJ === 'number' ? c.ecpcGrossJ : (typeof c.energyPerCorrectJ === 'number' ? c.energyPerCorrectJ : null),
          ecpcIncrementalJ: typeof c.ecpcIncrementalJ === 'number' ? c.ecpcIncrementalJ : null,
          energyPerOutputTokenCorrectResponsesJ:
            typeof c.energyPerOutputTokenCorrectResponsesJ === 'number' ? c.energyPerOutputTokenCorrectResponsesJ : null,
          meanEnergyPerAttemptJ: typeof c.meanEnergyPerAttemptJ === 'number' ? c.meanEnergyPerAttemptJ : null,
          ci95Accuracy: Array.isArray(c.ci95Accuracy) && c.ci95Accuracy.length === 2
            ? [Number(c.ci95Accuracy[0]), Number(c.ci95Accuracy[1])]
            : [0, 0],
          domain: (c.domain || 'cpu_package') as EnergyDomain
        }))
      );
    }

    if (runs.length === 0) return [];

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
      const key = `${label}__${executionTarget}__${domain}__${energyMethod}__${evaluationLayer}`;
      const existing = grouped.get(key);
      if (existing) {
        existing.runs.push(run);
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

      const meanEnergyPerAttemptJ =
        grossValues.length > 0
          ? Number((grossValues.reduce((a, b) => a + b, 0) / grossValues.length).toFixed(2))
          : null;

      const ecpcGrossJ =
        correctRuns.length > 0 && grossValues.length > 0
          ? Number((grossValues.reduce((a, b) => a + b, 0) / correctRuns.length).toFixed(2))
          : null;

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
        ecpcIncrementalJ: null,
        energyPerOutputTokenCorrectResponsesJ: null,
        meanEnergyPerAttemptJ,
        ci95Accuracy: [0, 0] as [number, number],
        domain: grp.domain
      };
    });

    return computePartitionedParetoFrontiers(derivedCandidates);
  }, [candidates, runs, loadedPayload, paretoEnergyAxis]);

  const handleDownloadHtmlReport = () => {
    if (!loadedPayload) return;
    const html = buildStandaloneHtmlReport({
      title: String(loadedPayload.title || loadedPayload.modelName || 'CasualWatt Report'),
      generatedAtUtc: String(loadedPayload.savedAtUtc || loadedPayload.wallTimeUtc || new Date().toISOString()),
      runs,
      candidates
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

  return (
    <div className="space-y-6">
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
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold border border-slate-700"
          >
            <Upload className="w-3.5 h-3.5 text-amber-400" />
            {lang === 'it' ? 'Carica File (.json/.jsonl)' : 'Load Local File'}
          </button>
          <button
            type="button"
            onClick={refreshFiles}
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
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold"
                  >
                    <FileCode className="w-3.5 h-3.5" /> HTML Report
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadCsv}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold border border-slate-700"
                  >
                    <Download className="w-3.5 h-3.5 text-emerald-400" /> CSV
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadJson}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold border border-slate-700"
                  >
                    <Download className="w-3.5 h-3.5 text-teal-400" /> JSON
                  </button>
                </div>
              </div>

              {/* Pareto Candidate Comparison Table (if comparison report) */}
              {candidates.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                    <Award className="w-4 h-4 text-emerald-400" />
                    {lang === 'it' ? 'Confronto Modelli & Frontiera di Pareto' : 'Multi-Model Pareto Comparison'}
                  </h4>
                  <div className="overflow-x-auto border border-slate-800 rounded-xl">
                    <table className="w-full text-left text-xs tabular-nums">
                      <thead className="bg-slate-950 text-[10px] uppercase text-slate-400 border-b border-slate-800">
                        <tr>
                          <th className="px-3 py-2">Candidate</th>
                          <th className="px-3 py-2">Target / Domain</th>
                          <th className="px-3 py-2">Accuracy (Wilson CI)</th>
                          <th className="px-3 py-2">Mean Energy</th>
                          <th className="px-3 py-2">ECPC (Gross / Inc)</th>
                          <th className="px-3 py-2">J/tok (Correct Resp.)</th>
                          <th className="px-3 py-2">Pareto</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70 font-mono">
                        {candidates.map((c, idx) => {
                          const ci = Array.isArray(c.ci95Accuracy) ? c.ci95Accuracy : [0, 0];
                          const cPerTok = c.energyPerOutputTokenCorrectResponsesJ ?? c.epclJPerToken;
                          const cEcpcGross = c.ecpcGrossJ ?? c.energyPerCorrectJ;
                          return (
                            <tr key={idx} className="bg-slate-950/40">
                              <td className="px-3 py-2 font-sans font-bold text-white">{String(c.label || c.id)}</td>
                              <td className="px-3 py-2 text-slate-300">{String(c.executionTarget || '')} / {String(c.domain || '')}</td>
                              <td className="px-3 py-2 text-teal-300">
                                {typeof c.accuracyScored === 'number' ? `${(c.accuracyScored * 100).toFixed(1)}%` : '—'} [{(ci[0] * 100).toFixed(0)}%, {(ci[1] * 100).toFixed(0)}%]
                              </td>
                              <td className="px-3 py-2 text-rose-300">{c.meanEnergyPerAttemptJ ?? '—'} J</td>
                              <td className="px-3 py-2 text-emerald-300 font-bold">
                                {cEcpcGross !== null && cEcpcGross !== undefined ? `${cEcpcGross} J` : 'UNDEFINED'}
                                {c.ecpcIncrementalJ !== null && c.ecpcIncrementalJ !== undefined ? ` / ${c.ecpcIncrementalJ} J` : ''}
                              </td>
                              <td className="px-3 py-2 text-teal-300 font-bold">
                                {cPerTok !== null && cPerTok !== undefined ? `${cPerTok} J/tok` : 'UNDEFINED'}
                              </td>
                              <td className="px-3 py-2">
                                {c.isOnFrontier ? <span className="text-emerald-400 font-bold">FRONTIER</span> : '—'}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Pareto Frontier Chart (Always shown above the response list when data is loaded) */}
              {paretoPartitions.length > 0 && (
                <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-4 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-slate-200 flex items-center gap-1.5">
                      <Sparkles className="w-4 h-4 text-emerald-400" />
                      {lang === 'it'
                        ? 'Grafico di Pareto: Accuratezza vs Energia'
                        : 'Pareto Frontier Chart: Accuracy vs Energy'}
                    </h4>
                    <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 rounded-lg p-0.5 text-[10px] font-mono">
                      <button
                        type="button"
                        onClick={() => setParetoEnergyAxis('ecpc')}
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

                  <div className={`grid gap-4 ${paretoPartitions.length > 1 ? 'grid-cols-1 xl:grid-cols-2' : 'grid-cols-1'}`}>
                    {paretoPartitions.map((part) => {
                      const plottable = part.candidates.filter(
                        c => c.energyPerCorrectJ !== null && Number.isFinite(c.energyPerCorrectJ)
                      );
                      const maxEnergy = Math.max(
                        1,
                        ...plottable.map(c => c.energyPerCorrectJ ?? 0)
                      );
                      const xPadMax = maxEnergy * 1.15;
                      const frontierPts = plottable
                        .filter(c => c.isOnFrontier)
                        .sort((a, b) => (a.energyPerCorrectJ ?? 0) - (b.energyPerCorrectJ ?? 0))
                        .map(c => {
                          const x = 48 + ((c.energyPerCorrectJ ?? 0) / xPadMax) * 320;
                          const y = 148 - c.accuracyScored * 122;
                          return `${x.toFixed(1)},${y.toFixed(1)}`;
                        });

                      return (
                        <div key={part.partitionKey} className="bg-slate-900/70 border border-slate-800 rounded-xl p-3.5 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono">
                            <span className="text-emerald-300 font-bold">
                              {part.executionTarget} • {part.domain}
                            </span>
                            <span className="text-slate-400">
                              {part.energyMethod} ({part.candidates.length} {part.candidates.length === 1 ? 'modello' : 'modelli'})
                            </span>
                          </div>

                          <svg viewBox="0 0 400 185" className="w-full h-52 overflow-visible">
                            {/* Axes */}
                            <line x1="48" y1="148" x2="380" y2="148" stroke="#334155" strokeWidth="1" />
                            <line x1="48" y1="20" x2="48" y2="148" stroke="#334155" strokeWidth="1" />

                            {/* Horizontal Y gridlines */}
                            <line x1="48" y1="26" x2="380" y2="26" stroke="#1e293b" strokeDasharray="3,3" strokeWidth="0.8" />
                            <line x1="48" y1="87" x2="380" y2="87" stroke="#1e293b" strokeDasharray="3,3" strokeWidth="0.8" />
                            <text x="42" y="29" fill="#64748b" fontSize="8" textAnchor="end">100%</text>
                            <text x="42" y="90" fill="#64748b" fontSize="8" textAnchor="end">50%</text>
                            <text x="42" y="151" fill="#64748b" fontSize="8" textAnchor="end">0%</text>

                            {/* X axis ticks */}
                            <text x="48" y="160" fill="#64748b" fontSize="8" textAnchor="middle">0 J</text>
                            <text x="208" y="160" fill="#64748b" fontSize="8" textAnchor="middle">
                              {(xPadMax / 2).toFixed(1)} J
                            </text>
                            <text x="368" y="160" fill="#64748b" fontSize="8" textAnchor="middle">
                              {xPadMax.toFixed(1)} J
                            </text>

                            {/* Axis Titles */}
                            <text x="214" y="176" fill="#94a3b8" fontSize="8.5" textAnchor="middle">
                              {paretoEnergyAxis === 'mean'
                                ? (lang === 'it' ? 'Energia Media per Run (J — minore è meglio) →' : 'Mean Energy per Run (J — lower is better) →')
                                : (lang === 'it' ? 'ECPC — Energia per Risposta Corretta (J — minore è meglio) →' : 'ECPC — Energy per Correct Answer (J — lower is better) →')}
                            </text>
                            <text x="12" y="86" fill="#94a3b8" fontSize="8.5" textAnchor="middle" transform="rotate(-90 12 86)">
                              {lang === 'it' ? 'Accuratezza (%) ↑' : 'Accuracy (%) ↑'}
                            </text>

                            {/* Pareto Frontier Polyline */}
                            {frontierPts.length > 1 && (
                              <polyline
                                points={frontierPts.join(' ')}
                                fill="none"
                                stroke="#10b981"
                                strokeWidth="1.6"
                                strokeDasharray="4,3"
                              />
                            )}

                            {/* Points */}
                            {plottable.map((c, ptIdx) => {
                              const x = 48 + ((c.energyPerCorrectJ ?? 0) / xPadMax) * 320;
                              const y = 148 - c.accuracyScored * 122;
                              const nearRight = x > 265;
                              const labelYOffset = ptIdx % 2 === 0 ? -7 : 10;
                              return (
                                <g key={c.id}>
                                  <title>
                                    {`${c.label}: ${(c.accuracyScored * 100).toFixed(1)}% | ${c.energyPerCorrectJ?.toFixed(2)} J${c.isOnFrontier ? ' (Pareto Frontier)' : ''}`}
                                  </title>
                                  <circle
                                    cx={x}
                                    cy={y}
                                    r={c.isOnFrontier ? 5.5 : 4}
                                    fill={c.isOnFrontier ? '#10b981' : '#64748b'}
                                    stroke={c.isOnFrontier ? '#a7f3d0' : '#94a3b8'}
                                    strokeWidth="1.5"
                                  />
                                  <text
                                    x={nearRight ? x - 7 : x + 7}
                                    y={Math.max(14, Math.min(143, y + labelYOffset))}
                                    textAnchor={nearRight ? 'end' : 'start'}
                                    fill={c.isOnFrontier ? '#34d399' : '#cbd5e1'}
                                    fontSize="8"
                                    fontWeight="bold"
                                  >
                                    {c.label} ({(c.accuracyScored * 100).toFixed(0)}%, {c.energyPerCorrectJ?.toFixed(1)}J)
                                  </text>
                                </g>
                              );
                            })}
                          </svg>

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

                          {plottable.length === 0 && (
                            <p className="text-[10px] font-mono text-amber-300/90">
                              {lang === 'it'
                                ? 'Nessun punto plottabile con ECPC (accuratezza 0% o energia UNAVAILABLE): prova il selettore "Energia Media (J/run)".'
                                : 'No plottable ECPC points (0% accuracy or energy UNAVAILABLE): try switching to "Mean Energy (J/run)".'}
                            </p>
                          )}
                        </div>
                      );
                    })}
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
                      const rawStatus = normalizeRawQualityStatus(r.rawStatus || r.qualityStatus);
                      const badge = r.qualityBadge || mapRawStatusToUiBadge(rawStatus);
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
                              <span className={`px-2 py-0.5 rounded font-bold border text-[10px] ${
                                badge === 'VALID'
                                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                                  : badge === 'UNCERTAIN'
                                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                                    : 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                              }`}>
                                {badge}
                              </span>
                              <span className="text-[10px] font-mono text-slate-400">raw_status: {rawStatus}</span>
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
                                EPCL: {ecpcVal !== null && ecpcVal !== undefined ? `${typeof ecpcVal === 'number' ? ecpcVal.toFixed(2) : ecpcVal} J` : 'UNDEF'}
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

                          {r.qualityMetrics?.reasons && r.qualityMetrics.reasons.length > 0 && (
                            <div className="flex items-start gap-2 text-[11px] font-mono text-slate-400">
                              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                              <span>{r.qualityMetrics.reasons.join(' • ')}</span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {runs.length === 0 && candidates.length === 0 && (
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
    </div>
  );
};
