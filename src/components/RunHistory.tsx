import React from 'react';
import { History, Download, Trash2, Zap, Leaf, DollarSign, Calendar, Cpu, HardDrive } from 'lucide-react';
import { BenchmarkResult, Language } from '../types';
import { TRANSLATIONS } from '../data/translations';

interface RunHistoryProps {
  lang: Language;
  history: BenchmarkResult[];
  onClearHistory: () => void;
}

export const RunHistory: React.FC<RunHistoryProps> = ({
  lang,
  history,
  onClearHistory
}) => {
  const t = TRANSLATIONS[lang];

  // Aggregates
  const totalRuns = history.length;
  const totalTokens = history.reduce((acc, r) => acc + r.totalTokens, 0);
  const totalJoules = history.reduce((acc, r) => acc + r.totalJoules, 0);
  const totalWh = totalJoules / 3600;
  const totalCost = history.reduce((acc, r) => acc + r.cost, 0);
  const totalCO2g = history.reduce((acc, r) => acc + r.co2Grams, 0);

  const handleExportCSV = () => {
    if (history.length === 0) return;

    const headers = [
      'Timestamp',
      'Model',
      'Quantization',
      'Hardware',
      'Grid Region',
      'Prompt Tokens',
      'Completion Tokens',
      'Total Tokens',
      'Duration (s)',
      'Tokens/s',
      'Avg Power (W)',
      'Total Joules',
      'Total Wh',
      'Joules/Token',
      'Cost',
      'CO2 (g)'
    ];

    const rows = history.map(r => [
      new Date(r.timestamp).toISOString(),
      `"${r.modelName}"`,
      `"${r.quantization}"`,
      `"${r.hardware.name}"`,
      `"${r.gridRegion.name}"`,
      r.promptTokens,
      r.completionTokens,
      r.totalTokens,
      (r.totalDurationMs / 1000).toFixed(2),
      r.tokensPerSecond,
      r.avgPowerWatts,
      r.totalJoules,
      (r.totalWattHours).toFixed(6),
      r.joulesPerToken,
      r.cost.toFixed(6),
      r.co2Grams.toFixed(4)
    ]);

    const csvContent = [headers.join(','), ...rows.map(row => row.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `casualwatt-history-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleExportJSON = () => {
    if (history.length === 0) return;
    const blob = new Blob([JSON.stringify(history, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `casualwatt-history-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      
      {/* Header & Aggregates */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-black text-white flex items-center gap-2">
              <History className="w-5 h-5 text-emerald-400" />
              {lang === 'it' ? 'Cronologia Esecuzioni Benchmark' : 'Benchmark Run History'}
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              {lang === 'it'
                ? 'Tutti i test energetici eseguiti in questa sessione salvati localmente.'
                : 'All energy benchmarks executed during this session stored in local persistence.'}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleExportCSV}
              disabled={history.length === 0}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-300 text-xs font-semibold border border-slate-700 transition-all"
            >
              <Download className="w-3.5 h-3.5 text-emerald-400" />
              {t.export.exportCsv}
            </button>
            <button
              onClick={handleExportJSON}
              disabled={history.length === 0}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-300 text-xs font-semibold border border-slate-700 transition-all"
            >
              <Download className="w-3.5 h-3.5 text-teal-400" />
              {t.export.exportJson}
            </button>
            <button
              onClick={onClearHistory}
              disabled={history.length === 0}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-950/40 hover:bg-rose-900/60 disabled:opacity-40 text-rose-300 text-xs font-semibold border border-rose-800/40 transition-all"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {t.export.clearHistory}
            </button>
          </div>
        </div>

        {/* Global Summary Stats */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-6 pt-5 border-t border-slate-800">
          <div className="bg-slate-950/70 p-3 rounded-xl border border-slate-800">
            <span className="text-[10px] uppercase font-bold text-slate-400 block">Total Runs</span>
            <span className="text-xl font-bold font-mono text-white mt-0.5 block">{totalRuns}</span>
          </div>

          <div className="bg-slate-950/70 p-3 rounded-xl border border-slate-800">
            <span className="text-[10px] uppercase font-bold text-slate-400 block">Total Tokens</span>
            <span className="text-xl font-bold font-mono text-teal-400 mt-0.5 block">{totalTokens.toLocaleString()}</span>
          </div>

          <div className="bg-slate-950/70 p-3 rounded-xl border border-slate-800">
            <span className="text-[10px] uppercase font-bold text-slate-400 block">Energy Consumed</span>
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

      {/* History Table */}
      {history.length > 0 ? (
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950/90 text-[10px] uppercase font-bold text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="px-4 py-3">Time</th>
                  <th className="px-4 py-3">Model</th>
                  <th className="px-4 py-3">Hardware</th>
                  <th className="px-4 py-3">Tokens</th>
                  <th className="px-4 py-3">Speed</th>
                  <th className="px-4 py-3">Avg Power</th>
                  <th className="px-4 py-3">Energy (J)</th>
                  <th className="px-4 py-3">J / Token</th>
                  <th className="px-4 py-3">Cost</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono">
                {history.map((run) => (
                  <tr key={run.id} className="hover:bg-slate-800/40 transition-colors">
                    <td className="px-4 py-3 text-slate-400 whitespace-nowrap">
                      {new Date(run.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                    </td>
                    <td className="px-4 py-3 text-white font-sans font-bold whitespace-nowrap">
                      {run.modelName} <span className="text-[10px] text-slate-400 font-mono">({run.quantization})</span>
                    </td>
                    <td className="px-4 py-3 text-slate-300 font-sans whitespace-nowrap">
                      {run.hardware.name}
                    </td>
                    <td className="px-4 py-3 text-slate-200">
                      {run.totalTokens}
                    </td>
                    <td className="px-4 py-3 text-teal-400 font-bold">
                      {run.tokensPerSecond} t/s
                    </td>
                    <td className="px-4 py-3 text-amber-400">
                      {run.avgPowerWatts} W
                    </td>
                    <td className="px-4 py-3 text-rose-400 font-bold">
                      {run.totalJoules} J
                    </td>
                    <td className="px-4 py-3 text-emerald-400 font-bold">
                      {run.joulesPerToken} J
                    </td>
                    <td className="px-4 py-3 text-purple-300">
                      {run.gridRegion.currencySymbol}{(run.cost * 100).toFixed(4)}¢
                    </td>
                  </tr>
                ))}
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
              ? 'Avvia un test energetico dal Banco di Prova per iniziare a registrare i consumi e le metriche di efficienza.'
              : 'Launch an energy test from the Live Test Bench to start recording wattage and efficiency metrics.'}
          </p>
        </div>
      )}

    </div>
  );
};
