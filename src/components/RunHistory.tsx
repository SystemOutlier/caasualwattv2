import React, { useState } from 'react';
import { History, Download, Trash2, FileJson, Save, FileBarChart2 } from 'lucide-react';
import { BenchmarkResult, Language, OllamaServerConfig } from '../types';
import { TRANSLATIONS } from '../data/translations';
import {
  exportCanonicalRunsToCsv,
  getQualityDisplayDescriptor,
  mapRawStatusToUiBadge,
  resolveEffectiveRunQualityStatus
} from '../utils/energyCalculator';
import { OllamaService } from '../services/ollamaService';

interface RunHistoryProps {
  lang: Language;
  history: BenchmarkResult[];
  serverConfig: OllamaServerConfig;
  onClearHistory: () => void;
  onOpenResultsViewer: () => void;
}

export const RunHistory: React.FC<RunHistoryProps> = ({
  lang,
  history,
  serverConfig,
  onClearHistory,
  onOpenResultsViewer
}) => {
  const t = TRANSLATIONS[lang];
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const totalRuns = history.length;
  const totalTokens = history.reduce((acc, r) => acc + (r.totalTokens || 0), 0);
  const totalJoules = history.reduce((acc, r) => acc + (r.totalJoules || 0), 0);
  const totalWh = totalJoules / 3600;
  const totalCost = history.reduce((acc, r) => acc + (r.cost || 0), 0);
  const totalCO2g = history.reduce((acc, r) => acc + (r.co2Grams || 0), 0);

  const handleExportCSV = () => {
    if (history.length === 0) return;
    const csvContent = exportCanonicalRunsToCsv(history);
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `casualwatt_results_${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleExportJSON = () => {
    if (history.length === 0) return;
    const canonical = {
      schemaVersion: 'casualwatt.canonical-export/0.3',
      reportKind: 'batch',
      exportedAtUtc: new Date().toISOString(),
      runCount: history.length,
      runs: history
    };
    const blob = new Blob([JSON.stringify(canonical, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `casualwatt-canonical-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleSaveBundleToDisk = async () => {
    if (history.length === 0) return;
    const fileId = `session_bundle_${Date.now().toString(36)}`;
    const res = await OllamaService.persistResultFile(
      {
        schemaVersion: 'casualwatt.canonical-export/0.3',
        reportKind: 'batch',
        fileId,
        title: `Session Archive (${history.length} runs)`,
        wallTimeUtc: new Date().toISOString(),
        runs: history
      },
      serverConfig.sensorBridgeConnected ? serverConfig.sensorBridgeHost : undefined
    );
    if (res.fileId) {
      setSavedNotice(`Saved ${res.fileId}.json & .csv`);
    }
  };

  const handleExportRawJournal = () => {
    if (history.length === 0) return;
    const lines: string[] = [];

    for (const run of history) {
      const rawStatus = resolveEffectiveRunQualityStatus(run);
      const badge = mapRawStatusToUiBadge(rawStatus);
      lines.push(
        JSON.stringify({
          record_type: 'run_header',
          run_id: run.runId || run.id,
          wall_time_utc: run.wallTimeUtc || new Date(run.timestamp).toISOString(),
          execution_target: run.executionTarget || 'local_ollama',
          protocol: run.protocolRecord || null,
          baseline_evidence: run.baselineEvidence || null,
          raw_status: rawStatus,
          quality_verdict: badge,
          quality_metrics: run.qualityMetrics || null,
          estimands: {
            gross: run.grossEnergy || null,
            incremental: run.incrementalEnergy || null,
            allocated: run.allocatedEnergy || null,
            cloud_modelled: run.cloudModelledEnergy || null,
            network: run.networkEnergy || null
          },
          evaluation: run.evaluation || null
        })
      );

      if (run.executionTarget !== 'cloud_model' && Array.isArray(run.rawSamples)) {
        for (const sample of run.rawSamples) {
          if (sample.domain === 'cloud_server') continue;
          lines.push(
            JSON.stringify({
              record_type: 'raw_sample',
              run_id: run.runId || run.id,
              ...sample
            })
          );
        }
      }
    }

    const blob = new Blob([lines.join('\n') + '\n'], { type: 'application/x-ndjson' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `casualwatt-raw-journal-${new Date().toISOString().slice(0, 10)}.jsonl`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-black text-white flex items-center gap-2">
              <History className="w-5 h-5 text-emerald-400" />
              {lang === 'it' ? 'RawJournal & Cronologia Esecuzioni' : 'RawJournal & Benchmark Run History'}
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              {lang === 'it'
                ? 'Esporta CSV canonico (con raw_status e quality_verdict), JSON, RawJournal JSONL o archivia su file per il Report Viewer.'
                : 'Export canonical CSV (with raw_status & quality_verdict), JSON, RawJournal JSONL, or save to disk for the Results Viewer.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={handleSaveBundleToDisk}
              disabled={history.length === 0}
              title={lang === 'it' ? 'Salva su disco il bundle di tutte le run in cronologia per l’Archivio Report' : 'Save all history runs to disk for the Results Viewer archive'}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 text-xs font-bold transition-all"
            >
              <Save className="w-3.5 h-3.5" />
              {lang === 'it' ? 'Salva File Report' : 'Save Report File'}
            </button>
            <button
              onClick={onOpenResultsViewer}
              title={lang === 'it' ? 'Apri la scheda Report Risultati per generare grafici Pareto e HTML' : 'Open Results Viewer to inspect Pareto charts and export HTML'}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-teal-500/15 hover:bg-teal-500/25 text-teal-300 text-xs font-semibold border border-teal-500/30 transition-all"
            >
              <FileBarChart2 className="w-3.5 h-3.5" />
              {lang === 'it' ? 'Report Viewer' : 'Results Page'}
            </button>
            <button
              onClick={handleExportRawJournal}
              disabled={history.length === 0}
              title={lang === 'it' ? 'Esporta i campioni grezzi riga per riga in formato JSONL' : 'Export line-delimited raw sample journal in JSONL format'}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-emerald-300 text-xs font-semibold border border-slate-700 transition-all"
            >
              <FileJson className="w-3.5 h-3.5" />
              {t.export.exportJsonl}
            </button>
            <button
              onClick={handleExportCSV}
              disabled={history.length === 0}
              title={lang === 'it' ? 'Scarica la tabella CSV canonica con domini, Quality Gate e soglie applicate' : 'Download canonical CSV table with energy domains, Quality Gate, and thresholds'}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-300 text-xs font-semibold border border-slate-700 transition-all"
            >
              <Download className="w-3.5 h-3.5 text-emerald-400" />
              {t.export.exportCsv}
            </button>
            <button
              onClick={handleExportJSON}
              disabled={history.length === 0}
              title={lang === 'it' ? 'Esporta la cronologia completa delle run in formato JSON' : 'Export full run history in JSON format'}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-300 text-xs font-semibold border border-slate-700 transition-all"
            >
              <Download className="w-3.5 h-3.5 text-teal-400" />
              {t.export.exportJson}
            </button>
            <button
              onClick={onClearHistory}
              disabled={history.length === 0}
              title={lang === 'it' ? 'Svuota la cronologia in memoria del browser (non cancella i file già salvati su disco)' : 'Clear in-browser run history (keeps files already saved on disk)'}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-950/40 hover:bg-rose-900/60 disabled:opacity-40 text-rose-300 text-xs font-semibold border border-rose-800/40 transition-all"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {t.export.clearHistory}
            </button>
          </div>
        </div>

        {savedNotice && (
          <div className="mt-4 bg-emerald-950/40 border border-emerald-500/30 rounded-xl px-4 py-2 text-xs font-mono text-emerald-300 flex items-center justify-between">
            <span>{savedNotice}</span>
            <button onClick={onOpenResultsViewer} className="underline text-white">Open in Results Viewer →</button>
          </div>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-6 pt-5 border-t border-slate-800 tabular-nums">
          <div className="bg-slate-950/70 p-3 rounded-xl border border-slate-800">
            <span className="text-[10px] uppercase font-bold text-slate-400 block">Total Runs</span>
            <span className="text-xl font-bold font-mono text-white mt-0.5 block">{totalRuns}</span>
          </div>

          <div className="bg-slate-950/70 p-3 rounded-xl border border-slate-800">
            <span className="text-[10px] uppercase font-bold text-slate-400 block">Total Tokens</span>
            <span className="text-xl font-bold font-mono text-teal-400 mt-0.5 block">{totalTokens.toLocaleString()}</span>
          </div>

          <div className="bg-slate-950/70 p-3 rounded-xl border border-slate-800">
            <span className="text-[10px] uppercase font-bold text-slate-400 block">Energy Sum</span>
            <span className="text-xl font-bold font-mono text-rose-400 mt-0.5 block">{(totalWh * 1000).toFixed(2)} mWh</span>
            <span className="text-[10px] text-slate-500">{totalJoules.toFixed(1)} Joules</span>
          </div>

          <div className="bg-slate-950/70 p-3 rounded-xl border border-slate-800">
            <span className="text-[10px] uppercase font-bold text-slate-400 block">Estimated Carbon</span>
            <span className="text-xl font-bold font-mono text-emerald-400 mt-0.5 block">{totalCO2g.toFixed(3)} g CO2</span>
            <span className="text-[10px] text-slate-500">${totalCost.toFixed(4)} total</span>
          </div>
        </div>
      </div>

      {history.length > 0 ? (
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs tabular-nums">
              <thead className="bg-slate-950/90 text-[10px] uppercase font-bold text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="px-4 py-3">Time</th>
                  <th className="px-4 py-3" title={lang === 'it' ? 'Verdetto UI e stato metrologico granulare raw_status' : 'UI verdict badge and granular metrological raw_status'}>Gate (Badge / Raw)</th>
                  <th className="px-4 py-3">Model</th>
                  <th className="px-4 py-3">Target / Source</th>
                  <th className="px-4 py-3">Tokens</th>
                  <th className="px-4 py-3">Speed</th>
                  <th className="px-4 py-3" title={lang === 'it' ? 'Energia lorda locale o stima Cloud C5 (domini mai sommati)' : 'Local gross energy or Cloud C5 estimate (never summed)'}>Gross / C5</th>
                  <th className="px-4 py-3" title={lang === 'it' ? 'Energia incrementale netta firmata sopra la baseline a riposo' : 'Signed net incremental energy above idle baseline'}>E_inc (Signed)</th>
                  <th className="px-4 py-3">Eval / Validation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono">
                {history.map((run) => {
                  const rawStatus = resolveEffectiveRunQualityStatus(run);
                  const statusDesc = getQualityDisplayDescriptor(rawStatus, lang, {
                    domain: run.grossEnergy?.domain,
                    method: run.grossEnergy?.method,
                    isSimulated: run.isSimulated
                  });
                  const incVal = run.incrementalJoules;
                  return (
                    <tr key={run.id} className="hover:bg-slate-800/40 transition-colors">
                      <td className="px-4 py-3 text-slate-400 whitespace-nowrap">
                        {new Date(run.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="flex flex-wrap items-center gap-1">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold border whitespace-nowrap shrink-0 ${statusDesc.pillClass}`}>
                            {statusDesc.qualityLabel}
                          </span>
                          <span className="text-[10px] text-slate-400">{rawStatus}</span>
                        </div>
                        <span className="text-[10px] text-slate-400 block mt-0.5">
                          {statusDesc.provenanceLabel}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-white font-sans font-bold whitespace-nowrap">
                        {run.modelName} <span className="text-[10px] text-slate-400 font-mono">({run.quantization})</span>
                      </td>
                      <td className="px-4 py-3 text-slate-300 text-[11px] whitespace-nowrap">
                        {run.sourceMode}
                      </td>
                      <td className="px-4 py-3 text-slate-200">{run.totalTokens}</td>
                      <td className="px-4 py-3 text-teal-400 font-bold">{run.tokensPerSecond} t/s</td>
                      <td className="px-4 py-3 text-rose-400 font-bold">
                        {run.totalJoules !== null && run.totalJoules !== undefined ? `${run.totalJoules} J` : 'UNAVAILABLE'}
                      </td>
                      <td className={`px-4 py-3 font-bold ${(incVal ?? 0) < 0 ? 'text-amber-400' : 'text-emerald-400'}`}>
                        {incVal !== undefined && incVal !== null ? (
                          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                            <span>{`${incVal >= 0 ? '+' : ''}${incVal} J`}</span>
                            {(rawStatus !== 'VALID' || run.baselineEvidence?.isStable === false) && (
                              <span
                                className="px-1 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[9px] font-bold"
                                title={lang === 'it' ? 'Valore mantenuto ma instabile (baseline non stabile o gate non VALID)' : 'Value retained but unstable (unstable baseline or non-VALID gate)'}
                              >
                                ⚠ {lang === 'it' ? 'instabile' : 'unstable'}
                              </span>
                            )}
                          </span>
                        ) : 'N/A'}
                      </td>
                      <td className="px-4 py-3 text-[11px] whitespace-nowrap">
                        {run.evaluation ? (
                          <div className="flex flex-wrap items-center gap-1">
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              run.evaluation.complianceStatus === 'pass'
                                ? 'bg-teal-500/15 text-teal-300'
                                : run.evaluation.complianceStatus === 'fail'
                                  ? 'bg-amber-500/15 text-amber-300'
                                  : 'bg-slate-800 text-slate-400'
                            }`}>
                              CONF:{(run.evaluation.complianceStatus || 'n/a').toUpperCase()}
                            </span>
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              run.evaluation.correctnessVerdict === 'correct' || run.evaluation.isCorrect === true
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : run.evaluation.correctnessVerdict === 'incorrect' || run.evaluation.isCorrect === false
                                  ? 'bg-rose-500/15 text-rose-300'
                                  : 'bg-slate-800 text-slate-300'
                            }`}>
                              {(
                                run.evaluation.correctnessVerdict ||
                                (run.evaluation.isCorrect === true ? 'correct' : run.evaluation.isCorrect === false ? 'incorrect' : 'unverified')
                              ).toUpperCase()}
                            </span>
                            {run.evaluation.judgeEnergyJ !== null && (
                              <span className="text-[10px] text-purple-300">({run.evaluation.judgeEnergyJ}J iso)</span>
                            )}
                          </div>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="bg-slate-900/60 border border-slate-800/80 rounded-2xl p-12 text-center">
          <History className="w-10 h-10 text-slate-600 mx-auto mb-3" />
          <h3 className="text-sm font-bold text-slate-300 mb-1">
            {lang === 'it' ? 'Nessun benchmark registrato' : 'No benchmark runs yet'}
          </h3>
          <p className="text-xs text-slate-500 max-w-sm mx-auto">
            {lang === 'it'
              ? 'Avvia una sessione dal Banco di Prova, Suite o Confronto Multi-Modello per registrare run e report.'
              : 'Launch a session from the Test Bench, Schema Suite, or Multi-Model Comparator to record runs and reports.'}
          </p>
        </div>
      )}
    </div>
  );
};
