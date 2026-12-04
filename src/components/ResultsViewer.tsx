import React, { useState, useEffect, useRef } from 'react';
import {
  FileBarChart2,
  RefreshCw,
  Upload,
  Download,
  FileCode,
  Award,
  Activity,
  ShieldCheck,
  Cloud
} from 'lucide-react';
import {
  Language,
  OllamaServerConfig,
  SavedResultSummary,
  BenchmarkResult
} from '../types';
import { OllamaService } from '../services/ollamaService';
import {
  buildStandaloneHtmlReport,
  exportCanonicalRunsToCsv,
  mapRawStatusToUiBadge,
  normalizeRawQualityStatus,
  computeEcpcMetrics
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

  const runs: BenchmarkResult[] = loadedPayload
    ? Array.isArray(loadedPayload.runs)
      ? loadedPayload.runs
      : loadedPayload.modelName || loadedPayload.runId
        ? [loadedPayload as BenchmarkResult]
        : []
    : [];
  const candidates: Array<Record<string, any>> = loadedPayload && Array.isArray(loadedPayload.candidates)
    ? loadedPayload.candidates
    : [];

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
                              <span className="text-slate-400 block text-[10px]">Gross / Modelled</span>
                              <span className="text-rose-400 font-bold block">{grossVal !== null ? `${grossVal} J` : 'UNAVAILABLE'}</span>
                              {r.cloudModelledEnergy?.tier && (
                                <span className="text-[9px] text-purple-300 block">{r.cloudModelledEnergy.tier}</span>
                              )}
                              {r.cloudModelledEnergy?.itEnergyJ !== null && r.cloudModelledEnergy?.itEnergyJ !== undefined && (
                                <span className="text-[9px] text-slate-400 block">
                                  IT {r.cloudModelledEnergy.itEnergyJ} J + PUE {r.cloudModelledEnergy.pueOverheadJ ?? 0} J
                                </span>
                              )}
                              {r.cloudTiming?.ttftE2eMs !== null && r.cloudTiming?.ttftE2eMs !== undefined && (
                                <span className="text-[9px] text-cyan-300 block">TTFT: {r.cloudTiming.ttftE2eMs} ms</span>
                              )}
                            </div>
                            <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                              <span className="text-slate-400 block text-[10px]">E_inc (Signed)</span>
                              <span className="text-emerald-400 font-bold">
                                {r.incrementalJoules !== null && r.incrementalJoules !== undefined ? `${r.incrementalJoules} J` : 'N/A'}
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
                              <span className="text-slate-400 block text-[10px]">Tokens / J·tok</span>
                              <span className="text-white font-bold block">{r.totalTokens ?? 0} @ {r.tokensPerSecond ?? 0} t/s</span>
                              <span className="text-slate-400 text-[10px]">
                                J/tot: {r.joulesPerTotalToken !== null && r.joulesPerTotalToken !== undefined ? r.joulesPerTotalToken.toFixed(4) : '—'} | J/out:{' '}
                                {r.joulesPerOutputToken !== null && r.joulesPerOutputToken !== undefined ? r.joulesPerOutputToken.toFixed(4) : '—'}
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
                              <span className="text-slate-400 block text-[10px]">ECPC / J·tok⁻¹</span>
                              <span className="text-emerald-300 font-bold block">
                                {ecpcVal !== null && ecpcVal !== undefined ? `${ecpcVal} J` : 'UNDEF'}
                                {ecpcIncVal !== null && ecpcIncVal !== undefined ? ` (${ecpcIncVal} inc)` : ''}
                              </span>
                              <span className="text-teal-300 text-[10px] block">
                                {perTokVal !== null && perTokVal !== undefined ? `${perTokVal} J/tok` : 'UNDEF'}
                              </span>
                            </div>
                          </div>

                          {r.promptText && (
                            <div className="bg-slate-900/70 p-2.5 rounded-lg border border-slate-800/80 space-y-1">
                              <div className="text-[10px] font-bold uppercase text-slate-400">Prompt &amp; Response Excerpt</div>
                              <p className="text-[11px] font-mono text-slate-300 line-clamp-2">{r.promptText}</p>
                              {r.responseSnippet && (
                                <p className="text-[11px] text-slate-400 line-clamp-3 border-t border-slate-800 pt-1 mt-1 whitespace-pre-wrap">
                                  {r.responseSnippet}
                                </p>
                              )}
                            </div>
                          )}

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
