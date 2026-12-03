import React, { useState } from 'react';
import { Layers, Play, CheckCircle2, Clock, Zap, Leaf, Award, Download, RefreshCw } from 'lucide-react';
import { OllamaModelInfo, HardwareProfile, QuantizationLevel, CarbonGridRegion, Language, OllamaServerConfig, BenchmarkResult } from '../types';
import { OllamaService } from '../services/ollamaService';
import { TRANSLATIONS } from '../data/translations';

interface BatchSuiteProps {
  lang: Language;
  serverConfig: OllamaServerConfig;
  selectedModel: OllamaModelInfo;
  selectedHardware: HardwareProfile;
  selectedQuant: QuantizationLevel;
  selectedRegion: CarbonGridRegion;
  onSaveResult: (res: BenchmarkResult) => void;
}

interface BenchmarkTask {
  id: string;
  category: string;
  categoryIt: string;
  name: string;
  prompt: string;
  expectedTokens: number;
}

const SUITE_TASKS: BenchmarkTask[] = [
  {
    id: 'code-gen',
    category: 'Code Generation',
    categoryIt: 'Generazione Codice',
    name: 'QuickSort in Python',
    prompt: 'Implement an in-place QuickSort algorithm in Python with detailed comments explaining partition logic and big-O analysis.',
    expectedTokens: 160
  },
  {
    id: 'math-reasoning',
    category: 'Math & Logic',
    categoryIt: 'Logica Matematica',
    name: 'Probability Puzzle',
    prompt: 'Three doors with Monty Hall problem. Formulate Bayesian equation explaining why switching doors yields a 2/3 win probability.',
    expectedTokens: 180
  },
  {
    id: 'summarization',
    category: 'Compression',
    categoryIt: 'Compressione & Sintesi',
    name: 'Executive Summary',
    prompt: 'Summarize the concept of carbon footprint in AI data centers into three actionable principles for software engineers.',
    expectedTokens: 140
  },
  {
    id: 'json-extraction',
    category: 'Structured Output',
    categoryIt: 'Dati Strutturati JSON',
    name: 'JSON Spec Parser',
    prompt: 'Extract hardware specifications for an edge AI node into strict valid JSON format with keys: cpu, gpu, tdp_watts, memory_bandwidth_gbs.',
    expectedTokens: 120
  }
];

export const BatchSuite: React.FC<BatchSuiteProps> = ({
  lang,
  serverConfig,
  selectedModel,
  selectedHardware,
  selectedQuant,
  selectedRegion,
  onSaveResult
}) => {
  const t = TRANSLATIONS[lang];
  const [isRunning, setIsRunning] = useState(false);
  const [currentTaskIndex, setCurrentTaskIndex] = useState<number>(-1);
  const [completedResults, setCompletedResults] = useState<BenchmarkResult[]>([]);

  const handleRunSuite = async () => {
    if (isRunning) return;
    setIsRunning(true);
    setCompletedResults([]);

    const results: BenchmarkResult[] = [];

    for (let i = 0; i < SUITE_TASKS.length; i++) {
      setCurrentTaskIndex(i);
      const task = SUITE_TASKS[i];

      try {
        const res = await OllamaService.runInference({
          prompt: task.prompt,
          model: selectedModel,
          hardware: selectedHardware,
          quant: selectedQuant,
          gridRegion: selectedRegion,
          host: serverConfig.host,
          forceSimulation: !serverConfig.isConnected,
          callbacks: {
            onToken: () => {},
            onPowerTick: () => {},
            onPhaseChange: () => {}
          }
        });

        results.push(res);
        setCompletedResults([...results]);
        onSaveResult(res);
      } catch (err) {
        console.error('Task error:', err);
      }
    }

    setIsRunning(false);
    setCurrentTaskIndex(-1);
  };

  // Aggregated Scorecard metrics
  const totalTokens = completedResults.reduce((acc, r) => acc + r.totalTokens, 0);
  const totalJoules = completedResults.reduce((acc, r) => acc + r.totalJoules, 0);
  const totalDurationSec = completedResults.reduce((acc, r) => acc + (r.totalDurationMs / 1000), 0);
  const totalWh = totalJoules / 3600;
  const avgSpeed = completedResults.length > 0
    ? (completedResults.reduce((acc, r) => acc + r.tokensPerSecond, 0) / completedResults.length).toFixed(1)
    : '0';
  const joulesPerToken = totalTokens > 0 ? (totalJoules / totalTokens).toFixed(3) : '0';

  // CasualWatt Grade
  const calculateGrade = (jPerTok: number) => {
    if (jPerTok <= 0) return '-';
    if (jPerTok < 0.8) return 'A+';
    if (jPerTok < 1.5) return 'A';
    if (jPerTok < 3.0) return 'B';
    if (jPerTok < 6.0) return 'C';
    return 'D';
  };

  const grade = calculateGrade(Number(joulesPerToken));

  const handleDownloadScorecard = () => {
    const report = {
      title: 'CasualWatt Energy Benchmark Report',
      model: selectedModel.name,
      hardware: selectedHardware.name,
      quantization: selectedQuant.name,
      gridRegion: selectedRegion.name,
      ecoGrade: grade,
      totalTokens,
      totalJoules: Number(totalJoules.toFixed(2)),
      totalWattHours: Number(totalWh.toFixed(4)),
      joulesPerToken: Number(joulesPerToken),
      avgTokensPerSecond: Number(avgSpeed),
      tasks: completedResults.map((r, i) => ({
        task: SUITE_TASKS[i]?.name,
        tokens: r.totalTokens,
        durationSeconds: (r.totalDurationMs / 1000).toFixed(2),
        joules: r.totalJoules,
        watts: r.avgPowerWatts
      }))
    };

    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `casualwatt-scorecard-${selectedModel.tag.replace(/[:.]/g, '-')}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      
      {/* Header */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-black text-white flex items-center gap-2">
              <Layers className="w-5 h-5 text-emerald-400" />
              {lang === 'it' ? 'Suite di Benchmark Energetico Standard' : 'Standardized Energy Benchmark Suite'}
            </h2>
            <p className="text-xs text-slate-400 mt-1 max-w-2xl">
              {lang === 'it'
                ? 'Esegue 4 carichi di lavoro rappresentativi (Codice, Matematica, Sintesi, JSON) per calcolare l\'indice di efficienza energetica globale.'
                : 'Runs 4 standardized inference workloads (Coding, Logic, Summary, JSON) to certify exact Joules/token and Eco Grade.'}
            </p>
          </div>

          <button
            onClick={handleRunSuite}
            disabled={isRunning}
            className={`flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-bold shadow-lg transition-all self-start md:self-auto ${
              isRunning
                ? 'bg-amber-500 text-slate-950 animate-pulse'
                : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-emerald-500/20'
            }`}
          >
            {isRunning ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin" />
                {lang === 'it' ? `Esecuzione Task ${currentTaskIndex + 1}/4...` : `Running Task ${currentTaskIndex + 1}/4...`}
              </>
            ) : (
              <>
                <Play className="w-4 h-4 fill-slate-950" />
                {lang === 'it' ? 'Avvia Suite Completa' : 'Run Full Benchmark Suite'}
              </>
            )}
          </button>
        </div>

        {/* Selected target info pill */}
        <div className="mt-4 pt-3 border-t border-slate-800 flex flex-wrap gap-4 text-xs font-mono text-slate-300">
          <span>Model: <strong className="text-emerald-400">{selectedModel.name}</strong></span>
          <span>Quant: <strong className="text-amber-400">{selectedQuant.name}</strong></span>
          <span>Hardware: <strong className="text-teal-400">{selectedHardware.name}</strong></span>
          <span>Grid: <strong className="text-slate-200">{selectedRegion.name}</strong></span>
        </div>
      </div>

      {/* Task List */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {SUITE_TASKS.map((task, idx) => {
          const isCurrent = currentTaskIndex === idx;
          const result = completedResults[idx];
          const isDone = !!result;

          return (
            <div
              key={task.id}
              className={`bg-slate-900/90 border rounded-2xl p-5 shadow-lg transition-all ${
                isCurrent
                  ? 'border-amber-500 ring-2 ring-amber-500/20 bg-slate-900'
                  : isDone
                  ? 'border-emerald-500/50'
                  : 'border-slate-800'
              }`}
            >
              <div className="flex items-start justify-between gap-3 mb-2">
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 block">
                    Task 0{idx + 1} • {lang === 'it' ? task.categoryIt : task.category}
                  </span>
                  <h3 className="font-bold text-white text-sm">
                    {task.name}
                  </h3>
                </div>

                <div>
                  {isCurrent ? (
                    <RefreshCw className="w-5 h-5 text-amber-400 animate-spin" />
                  ) : isDone ? (
                    <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                  ) : (
                    <Clock className="w-5 h-5 text-slate-600" />
                  )}
                </div>
              </div>

              <p className="text-xs text-slate-400 mb-4 line-clamp-2 italic font-mono bg-slate-950/60 p-2.5 rounded-lg border border-slate-800/60">
                "{task.prompt}"
              </p>

              {result ? (
                <div className="grid grid-cols-3 gap-2 text-center text-xs bg-slate-950 p-2.5 rounded-xl border border-slate-800 font-mono">
                  <div>
                    <span className="text-[10px] text-slate-400 block">Tokens</span>
                    <span className="font-bold text-slate-200">{result.totalTokens}</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-400 block">Speed</span>
                    <span className="font-bold text-teal-400">{result.tokensPerSecond} t/s</span>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-400 block">Energy</span>
                    <span className="font-bold text-rose-400">{result.totalJoules} J</span>
                  </div>
                </div>
              ) : (
                <div className="text-[11px] text-slate-500 font-mono">
                  {isCurrent ? 'Running inference & calculating wattage...' : 'Pending execution'}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Aggregate Scorecard Result */}
      {completedResults.length === SUITE_TASKS.length && (
        <div className="bg-gradient-to-tr from-slate-900 via-slate-900 to-emerald-950/40 border border-emerald-500/40 rounded-2xl p-6 shadow-2xl space-y-5">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-slate-800 pb-4">
            <div className="flex items-center gap-3">
              <div className="w-14 h-14 rounded-2xl bg-emerald-500/20 border border-emerald-500/50 flex items-center justify-center text-2xl font-black text-emerald-400">
                {grade}
              </div>
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 block">
                  {lang === 'it' ? 'SCHEDA CERTIFICAZIONE ENERGETICA' : 'ENERGY EFFICIENCY SCORECARD'}
                </span>
                <h3 className="text-lg font-bold text-white">
                  {selectedModel.name} on {selectedHardware.name}
                </h3>
              </div>
            </div>

            <button
              onClick={handleDownloadScorecard}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold border border-slate-700 transition-all"
            >
              <Download className="w-4 h-4 text-emerald-400" />
              Download Scorecard (JSON)
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="bg-slate-950/80 p-3.5 rounded-xl border border-slate-800">
              <span className="text-slate-400 block text-[10px] uppercase font-bold">Total Tokens Evaluated</span>
              <span className="text-xl font-bold font-mono text-white mt-1 block">{totalTokens}</span>
              <span className="text-[10px] text-slate-400">{totalDurationSec.toFixed(1)}s total wall time</span>
            </div>

            <div className="bg-slate-950/80 p-3.5 rounded-xl border border-slate-800">
              <span className="text-slate-400 block text-[10px] uppercase font-bold">Total Energy (Joules)</span>
              <span className="text-xl font-bold font-mono text-rose-400 mt-1 block">{totalJoules.toFixed(1)} J</span>
              <span className="text-[10px] text-slate-400">{(totalWh * 1000).toFixed(2)} mWh</span>
            </div>

            <div className="bg-slate-950/80 p-3.5 rounded-xl border border-slate-800">
              <span className="text-slate-400 block text-[10px] uppercase font-bold">Joules / Token</span>
              <span className="text-xl font-bold font-mono text-emerald-400 mt-1 block">{joulesPerToken} J</span>
              <span className="text-[10px] text-slate-400">Lower is better</span>
            </div>

            <div className="bg-slate-950/80 p-3.5 rounded-xl border border-slate-800">
              <span className="text-slate-400 block text-[10px] uppercase font-bold">Average Token Velocity</span>
              <span className="text-xl font-bold font-mono text-teal-400 mt-1 block">{avgSpeed} t/s</span>
              <span className="text-[10px] text-slate-400">Across 4 diverse tasks</span>
            </div>
          </div>
        </div>
      )}

    </div>
  );
};
