import React, { useState, useRef, useEffect } from 'react';
import { Play, Square, Zap, Gauge, Flame, DollarSign, Leaf, Cpu, HardDrive, Smartphone, Car, Droplets, Lightbulb, Copy, Check, ChevronDown, ChevronUp, Sparkles, AlertCircle } from 'lucide-react';
import { OllamaModelInfo, HardwareProfile, QuantizationLevel, CarbonGridRegion, BenchmarkResult, Language, OllamaServerConfig } from '../types';
import { OLLAMA_MODELS } from '../data/models';
import { HARDWARE_PROFILES } from '../data/hardware';
import { QUANTIZATION_LEVELS } from '../data/quantization';
import { CARBON_GRID_REGIONS } from '../data/carbonIntensity';
import { calculateModelMemoryGB, estimateTokenSpeed, calculatePowerDrawWatts } from '../utils/energyCalculator';
import { OllamaService } from '../services/ollamaService';
import { TRANSLATIONS } from '../data/translations';

interface LiveTestBenchProps {
  lang: Language;
  serverConfig: OllamaServerConfig;
  onSaveResult: (result: BenchmarkResult) => void;
  selectedHardware: HardwareProfile;
  setSelectedHardware: (hw: HardwareProfile) => void;
  selectedModel: OllamaModelInfo;
  setSelectedModel: (m: OllamaModelInfo) => void;
  selectedQuant: QuantizationLevel;
  setSelectedQuant: (q: QuantizationLevel) => void;
  selectedRegion: CarbonGridRegion;
  setSelectedRegion: (r: CarbonGridRegion) => void;
}

const SAMPLE_PROMPTS = [
  {
    label: 'Reasoning Logic',
    labelIt: 'Logica & Ragionamento',
    prompt: 'Solve step-by-step: A farmer has 17 sheep. All but 9 run away. How many sheep does the farmer have left, and why?'
  },
  {
    label: 'Python Algorithm',
    labelIt: 'Algoritmo Python',
    prompt: 'Write an optimized Python function that calculates prime factors of an integer with O(sqrt(n)) time complexity and type hints.'
  },
  {
    label: 'Green AI & Watts',
    labelIt: 'Green AI & Energia',
    prompt: 'Explain why autoregressive LLM decoding is bottlenecked by GPU memory bandwidth rather than raw TFLOPS, and how quantization saves energy.'
  },
  {
    label: 'Quick Query',
    labelIt: 'Domanda Rapida',
    prompt: 'Provide three key benefits of running open-weight LLMs locally with Ollama.'
  }
];

export const LiveTestBench: React.FC<LiveTestBenchProps> = ({
  lang,
  serverConfig,
  onSaveResult,
  selectedHardware,
  setSelectedHardware,
  selectedModel,
  setSelectedModel,
  selectedQuant,
  setSelectedQuant,
  selectedRegion,
  setSelectedRegion
}) => {
  const t = TRANSLATIONS[lang];
  
  const [promptText, setPromptText] = useState(SAMPLE_PROMPTS[0].prompt);
  const [isRunning, setIsRunning] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'prefilling' | 'decoding' | 'completed'>('idle');
  
  // Real-time telemetry states
  const [currentWatts, setCurrentWatts] = useState<number>(selectedHardware.idleWatts);
  const [tokensCount, setTokensCount] = useState<number>(0);
  const [streamedText, setStreamedText] = useState<string>('');
  const [powerPoints, setPowerPoints] = useState<{ timestamp: number; watts: number; tokens: number }[]>([]);
  const [lastResult, setLastResult] = useState<BenchmarkResult | null>(null);
  const [copied, setCopied] = useState(false);
  const [showThinking, setShowThinking] = useState(true);

  // Compute theoretical estimates
  const modelVramGB = calculateModelMemoryGB(selectedModel, selectedQuant);
  const speeds = estimateTokenSpeed(selectedModel, selectedHardware, selectedQuant);
  const expectedPrefillWatts = calculatePowerDrawWatts(selectedHardware, 'prefill', selectedModel, selectedQuant);
  const expectedDecodeWatts = calculatePowerDrawWatts(selectedHardware, 'decode', selectedModel, selectedQuant);

  // Power color badge helper
  const getPowerColor = (w: number) => {
    if (w < 40) return 'text-emerald-400 bg-emerald-950/70 border-emerald-500/30';
    if (w < 150) return 'text-teal-300 bg-teal-950/70 border-teal-500/30';
    if (w < 300) return 'text-amber-400 bg-amber-950/70 border-amber-500/30';
    return 'text-rose-400 bg-rose-950/70 border-rose-500/30';
  };

  const handleStartBenchmark = async () => {
    if (isRunning) return;

    setIsRunning(true);
    setPhase('prefilling');
    setStreamedText('');
    setTokensCount(0);
    setPowerPoints([{ timestamp: 0, watts: expectedPrefillWatts, tokens: 0 }]);
    setLastResult(null);

    try {
      const result = await OllamaService.runInference({
        prompt: promptText,
        model: selectedModel,
        hardware: selectedHardware,
        quant: selectedQuant,
        gridRegion: selectedRegion,
        host: serverConfig.host,
        forceSimulation: !serverConfig.isConnected,
        callbacks: {
          onToken: (_token, accumulated) => {
            setStreamedText(accumulated);
          },
          onPowerTick: (watts, count, elapsedMs) => {
            setCurrentWatts(watts);
            setTokensCount(count);
            setPowerPoints(prev => {
              const updated = [...prev, { timestamp: Math.round(elapsedMs), watts, tokens: count }];
              return updated.slice(-60); // keep recent 60 ticks
            });
          },
          onPhaseChange: (newPhase) => {
            if (newPhase === 'prefilling') setPhase('prefilling');
            else if (newPhase === 'decoding') setPhase('decoding');
            else if (newPhase === 'completed') setPhase('completed');
          }
        }
      });

      setLastResult(result);
      onSaveResult(result);
      setCurrentWatts(selectedHardware.idleWatts);
      setPhase('completed');
    } catch (err: any) {
      console.error('Benchmark error:', err);
      setPhase('idle');
      setCurrentWatts(selectedHardware.idleWatts);
    } finally {
      setIsRunning(false);
    }
  };

  const handleCopyResult = () => {
    if (!lastResult) return;
    navigator.clipboard.writeText(JSON.stringify(lastResult, null, 2));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  // Thinking content splitter for DeepSeek-R1
  const renderResponseText = (text: string) => {
    const thinkMatch = text.match(/<think>([\s\S]*?)<\/think>/);
    if (thinkMatch) {
      const thinkContent = thinkMatch[1].trim();
      const afterContent = text.replace(/<think>[\s\S]*?<\/think>/, '').trim();
      return (
        <div className="space-y-3">
          <div className="border border-purple-500/30 bg-purple-950/20 rounded-xl overflow-hidden">
            <button
              onClick={() => setShowThinking(!showThinking)}
              className="w-full px-4 py-2 bg-purple-950/40 text-purple-300 flex items-center justify-between text-xs font-semibold hover:bg-purple-900/40 transition-colors"
            >
              <span className="flex items-center gap-2">
                <Sparkles className="w-3.5 h-3.5 text-purple-400" />
                DeepSeek-R1 Chain-of-Thought (Reasoning Steps)
              </span>
              {showThinking ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
            {showThinking && (
              <div className="p-4 text-xs font-mono text-purple-200/90 whitespace-pre-wrap leading-relaxed border-t border-purple-500/20 max-h-56 overflow-y-auto">
                {thinkContent}
              </div>
            )}
          </div>
          <div className="whitespace-pre-wrap text-sm text-slate-200 leading-relaxed font-sans">
            {afterContent || 'Generating final answer...'}
          </div>
        </div>
      );
    }
    return <div className="whitespace-pre-wrap text-sm text-slate-200 leading-relaxed font-sans">{text}</div>;
  };

  return (
    <div className="space-y-6">
      
      {/* Top Configuration Grid */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-5 shadow-xl">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          
          {/* Target Model */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5 flex items-center gap-1.5">
              <HardDrive className="w-3.5 h-3.5 text-emerald-400" />
              {t.bench.modelLabel}
            </label>
            <select
              value={selectedModel.id}
              onChange={(e) => {
                const found = OLLAMA_MODELS.find(m => m.id === e.target.value);
                if (found) setSelectedModel(found);
              }}
              disabled={isRunning}
              aria-label={t.bench.modelLabel}
              className="w-full bg-slate-950 border border-slate-700/80 rounded-xl px-3 py-2 text-xs font-semibold text-slate-200 focus:outline-none focus:border-emerald-500 transition-all cursor-pointer"
            >
              {OLLAMA_MODELS.map(m => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.parameterLabel}) — ~{m.memorySizeGB}GB
                </option>
              ))}
            </select>
            <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400 px-1">
              <span>VRAM: <strong className="text-slate-200">{modelVramGB} GB</strong></span>
              <span>Context: <strong className="text-slate-200">{selectedModel.contextLength.toLocaleString()}</strong></span>
            </div>
          </div>

          {/* Hardware Platform */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5 flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5 text-teal-400" />
              {t.bench.hardwareLabel}
            </label>
            <select
              value={selectedHardware.id}
              onChange={(e) => {
                const found = HARDWARE_PROFILES.find(h => h.id === e.target.value);
                if (found) setSelectedHardware(found);
              }}
              disabled={isRunning}
              aria-label={t.bench.hardwareLabel}
              className="w-full bg-slate-950 border border-slate-700/80 rounded-xl px-3 py-2 text-xs font-semibold text-slate-200 focus:outline-none focus:border-teal-500 transition-all cursor-pointer"
            >
              {HARDWARE_PROFILES.map(h => (
                <option key={h.id} value={h.id}>
                  {h.name}
                </option>
              ))}
            </select>
            <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400 px-1">
              <span>Idle: <strong className="text-slate-200">{selectedHardware.idleWatts}W</strong></span>
              <span>Max: <strong className="text-slate-200">{selectedHardware.maxComputeWatts}W</strong></span>
              <span>Bandwidth: <strong className="text-slate-200">{selectedHardware.memoryBandwidthGBs} GB/s</strong></span>
            </div>
          </div>

          {/* Quantization */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5 flex items-center gap-1.5">
              <Zap className="w-3.5 h-3.5 text-amber-400" />
              {t.bench.quantLabel}
            </label>
            <select
              value={selectedQuant.id}
              onChange={(e) => {
                const found = QUANTIZATION_LEVELS.find(q => q.id === e.target.value);
                if (found) setSelectedQuant(found);
              }}
              disabled={isRunning}
              aria-label={t.bench.quantLabel}
              className="w-full bg-slate-950 border border-slate-700/80 rounded-xl px-3 py-2 text-xs font-semibold text-slate-200 focus:outline-none focus:border-amber-500 transition-all cursor-pointer"
            >
              {QUANTIZATION_LEVELS.map(q => (
                <option key={q.id} value={q.id}>
                  {q.name}
                </option>
              ))}
            </select>
            <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400 px-1">
              <span>Bits/weight: <strong className="text-slate-200">{selectedQuant.bitsPerWeight}</strong></span>
              <span>Est. Speed: <strong className="text-slate-200">{speeds.genTokensPerSec} t/s</strong></span>
            </div>
          </div>

          {/* Carbon Grid & Cost */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5 flex items-center gap-1.5">
              <Leaf className="w-3.5 h-3.5 text-emerald-400" />
              {t.bench.regionLabel}
            </label>
            <select
              value={selectedRegion.code}
              onChange={(e) => {
                const found = CARBON_GRID_REGIONS.find(r => r.code === e.target.value);
                if (found) setSelectedRegion(found);
              }}
              disabled={isRunning}
              aria-label={t.bench.regionLabel}
              className="w-full bg-slate-950 border border-slate-700/80 rounded-xl px-3 py-2 text-xs font-semibold text-slate-200 focus:outline-none focus:border-emerald-500 transition-all cursor-pointer"
            >
              {CARBON_GRID_REGIONS.map(r => (
                <option key={r.code} value={r.code}>
                  {r.flag} {r.name} ({r.gCO2PerKWh} g/kWh)
                </option>
              ))}
            </select>
            <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400 px-1">
              <span>Grid: <strong className="text-slate-200">{selectedRegion.gCO2PerKWh} gCO2/kWh</strong></span>
              <span>Tariff: <strong className="text-slate-200">{selectedRegion.currencySymbol}{selectedRegion.defaultCostPerKWh}/kWh</strong></span>
            </div>
          </div>

        </div>
      </div>

      {/* Main Execution & Telemetry Area */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        
        {/* Left Column: Prompt Input & Action */}
        <div className="lg:col-span-5 space-y-4">
          
          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-5 shadow-xl flex flex-col h-full">
            
            {/* Header & Sample Chips */}
            <div className="mb-3">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                  {lang === 'it' ? 'Prompt di Inferenza' : 'Inference Prompt'}
                </span>
                <span className="text-xs text-slate-400 font-mono">
                  ~{Math.round(promptText.length / 3.8)} prompt tokens
                </span>
              </div>

              {/* Sample Prompt Chips */}
              <div className="flex flex-wrap gap-1.5 mb-2">
                {SAMPLE_PROMPTS.map((p, idx) => (
                  <button
                    key={idx}
                    type="button"
                    disabled={isRunning}
                    onClick={() => setPromptText(p.prompt)}
                    className="text-[11px] px-2.5 py-1 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700/50 transition-all"
                  >
                    {lang === 'it' ? p.labelIt : p.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Prompt Textarea */}
            <textarea
              value={promptText}
              onChange={(e) => setPromptText(e.target.value)}
              disabled={isRunning}
              rows={5}
              placeholder={t.bench.customPrompt}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs sm:text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-emerald-500 transition-all resize-none font-mono"
            />

            {/* Benchmark Button */}
            <div className="mt-4 pt-3 border-t border-slate-800/80 flex items-center justify-between gap-3">
              <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
                <span className={`w-2 h-2 rounded-full ${serverConfig.isConnected ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'}`} />
                {serverConfig.isConnected ? (
                  <span>Live: <code className="text-slate-300">{serverConfig.host}</code></span>
                ) : (
                  <span>CasualWatt High-Precision Physics Engine</span>
                )}
              </div>

              <button
                onClick={handleStartBenchmark}
                disabled={isRunning || !promptText.trim()}
                className={`flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs sm:text-sm font-bold shadow-lg transition-all ${
                  isRunning
                    ? 'bg-amber-500 text-slate-950 cursor-not-allowed animate-pulse'
                    : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-emerald-500/20 active:scale-95'
                }`}
              >
                {isRunning ? (
                  <>
                    <Square className="w-4 h-4 fill-slate-950 animate-spin" />
                    {t.bench.running}
                  </>
                ) : (
                  <>
                    <Play className="w-4 h-4 fill-slate-950" />
                    {t.bench.runBenchmark}
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Physical Spec Callout Box */}
          <div className="bg-slate-900/60 border border-slate-800/80 rounded-2xl p-4 text-xs space-y-2">
            <div className="flex items-center justify-between font-bold text-slate-300">
              <span className="flex items-center gap-1.5">
                <Zap className="w-3.5 h-3.5 text-amber-400" />
                {lang === 'it' ? 'Fisica dell\'Inferenza' : 'Inference Physics Model'}
              </span>
              <span className="text-[11px] text-slate-400 font-mono">
                {selectedModel.family} / {selectedHardware.category}
              </span>
            </div>
            <p className="text-slate-400 leading-relaxed text-[11px]">
              {lang === 'it' ? (
                <>La fase di decodifica richiede il trasferimento di <strong className="text-emerald-400">{modelVramGB} GB</strong> per ogni singolo token emesso attraverso il bus di memoria ({selectedHardware.memoryBandwidthGBs} GB/s). Con quantizzazione <strong className="text-amber-400">{selectedQuant.name}</strong>, il consumo è stimato a ~{expectedDecodeWatts}W.</>
              ) : (
                <>Decoding phase transfers <strong className="text-emerald-400">{modelVramGB} GB</strong> of weights per generated token across the {selectedHardware.memoryBandwidthGBs} GB/s bus. Under <strong className="text-amber-400">{selectedQuant.name}</strong>, expected active draw is ~{expectedDecodeWatts}W.</>
              )}
            </p>
          </div>

        </div>

        {/* Right Column: Live Telemetry & Output */}
        <div className="lg:col-span-7 space-y-4">
          
          {/* Real-time Telemetry Dashboard Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            
            {/* Live Power Draw (Watts) */}
            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5 shadow-lg relative overflow-hidden">
              <div className="flex items-center justify-between text-slate-400 text-xs mb-1">
                <span className="font-semibold uppercase tracking-wider">{t.bench.realtimePower}</span>
                <Zap className="w-3.5 h-3.5 text-amber-400" />
              </div>
              <div className="flex items-baseline gap-1.5">
                <span className={`text-2xl sm:text-3xl font-black font-mono tracking-tight ${isRunning ? 'text-amber-400' : 'text-slate-100'}`}>
                  {currentWatts}
                </span>
                <span className="text-xs font-bold text-slate-400">Watts</span>
              </div>
              <div className="mt-2 w-full bg-slate-950 rounded-full h-1.5 overflow-hidden">
                <div
                  className="bg-gradient-to-r from-emerald-500 via-amber-400 to-rose-500 h-full transition-all duration-300"
                  style={{ width: `${Math.min(100, (currentWatts / selectedHardware.maxComputeWatts) * 100)}%` }}
                />
              </div>
              <div className="mt-1 flex justify-between text-[10px] text-slate-400 font-mono">
                <span>{selectedHardware.idleWatts}W idle</span>
                <span>{selectedHardware.maxComputeWatts}W max</span>
              </div>
            </div>

            {/* Token Velocity */}
            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5 shadow-lg">
              <div className="flex items-center justify-between text-slate-400 text-xs mb-1">
                <span className="font-semibold uppercase tracking-wider">{t.bench.tokensSec}</span>
                <Gauge className="w-3.5 h-3.5 text-teal-400" />
              </div>
              <div className="flex items-baseline gap-1.5">
                <span className="text-2xl sm:text-3xl font-black font-mono tracking-tight text-teal-400">
                  {lastResult ? lastResult.tokensPerSecond : speeds.genTokensPerSec}
                </span>
                <span className="text-xs font-bold text-slate-400">tok/s</span>
              </div>
              <p className="mt-2 text-[10px] text-slate-400">
                {phase === 'prefilling' ? 'Prompt Prefill...' : phase === 'decoding' ? 'Active Generation' : 'Bandwidth Bound'}
              </p>
            </div>

            {/* Energy Consumed (Joules & Wh) */}
            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5 shadow-lg">
              <div className="flex items-center justify-between text-slate-400 text-xs mb-1">
                <span className="font-semibold uppercase tracking-wider">{t.bench.totalEnergy}</span>
                <Flame className="w-3.5 h-3.5 text-rose-400" />
              </div>
              <div className="flex items-baseline gap-1.5">
                <span className="text-2xl sm:text-3xl font-black font-mono tracking-tight text-rose-400">
                  {lastResult ? lastResult.totalJoules : (tokensCount > 0 ? (currentWatts * 0.2 * tokensCount / 10).toFixed(1) : '0.00')}
                </span>
                <span className="text-xs font-bold text-slate-400">Joules</span>
              </div>
              <p className="mt-2 text-[10px] text-slate-400 font-mono">
                {lastResult ? `${(lastResult.totalWattHours * 1000).toFixed(3)} mWh` : '0.000 mWh'}
              </p>
            </div>

            {/* Carbon & Cost */}
            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3.5 shadow-lg">
              <div className="flex items-center justify-between text-slate-400 text-xs mb-1">
                <span className="font-semibold uppercase tracking-wider">{t.bench.carbonCost}</span>
                <Leaf className="w-3.5 h-3.5 text-emerald-400" />
              </div>
              <div className="flex items-baseline gap-1.5">
                <span className="text-2xl sm:text-3xl font-black font-mono tracking-tight text-emerald-400">
                  {lastResult ? `${(lastResult.co2Grams * 1000).toFixed(2)}` : '0.00'}
                </span>
                <span className="text-xs font-bold text-slate-400">mg CO2</span>
              </div>
              <p className="mt-2 text-[10px] text-slate-400 font-mono">
                {lastResult ? `${selectedRegion.currencySymbol}${(lastResult.cost * 100).toFixed(4)} ¢` : `${selectedRegion.currencySymbol}0.000 ¢`}
              </p>
            </div>

          </div>

          {/* Power Curve Graph (SVG Waveform) */}
          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 shadow-xl">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-300">
                  {lang === 'it' ? 'Curva di Potenza Elettrica (Watt nel Tempo)' : 'Electrical Power Curve (Watts vs Time)'}
                </span>
                <span className={`text-[10px] px-2 py-0.5 rounded-full border font-mono ${getPowerColor(currentWatts)}`}>
                  {phase === 'prefilling' ? 'PREFILL (HIGH LOAD)' : phase === 'decoding' ? 'DECODE (STREAM)' : phase === 'completed' ? 'IDLE' : 'STANDBY'}
                </span>
              </div>
              <span className="text-[11px] text-slate-400 font-mono">
                {powerPoints.length} telemetry ticks
              </span>
            </div>

            {/* SVG Visualizer */}
            <div className="h-28 w-full bg-slate-950/90 rounded-xl p-2 border border-slate-800/80 relative flex items-end">
              {powerPoints.length > 1 ? (
                <svg className="w-full h-full overflow-visible" preserveAspectRatio="none" viewBox="0 0 100 100">
                  <defs>
                    <linearGradient id="powerGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#10b981" stopOpacity="0.4" />
                      <stop offset="100%" stopColor="#10b981" stopOpacity="0.0" />
                    </linearGradient>
                  </defs>
                  {/* Grid Lines */}
                  <line x1="0" y1="25" x2="100" y2="25" stroke="#1e293b" strokeDasharray="2,2" strokeWidth="0.5" />
                  <line x1="0" y1="50" x2="100" y2="50" stroke="#1e293b" strokeDasharray="2,2" strokeWidth="0.5" />
                  <line x1="0" y1="75" x2="100" y2="75" stroke="#1e293b" strokeDasharray="2,2" strokeWidth="0.5" />
                  
                  {/* Line graph path */}
                  {(() => {
                    const maxW = Math.max(selectedHardware.maxComputeWatts, ...powerPoints.map(p => p.watts));
                    const points = powerPoints.map((p, i) => {
                      const x = (i / (powerPoints.length - 1)) * 100;
                      const y = 100 - (p.watts / maxW) * 90;
                      return `${x},${y}`;
                    }).join(' ');
                    const areaPoints = `0,100 ${points} 100,100`;

                    return (
                      <>
                        <polygon points={areaPoints} fill="url(#powerGrad)" />
                        <polyline points={points} fill="none" stroke="#10b981" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                      </>
                    );
                  })()}
                </svg>
              ) : (
                <div className="w-full h-full flex items-center justify-center text-xs text-slate-500 font-mono">
                  {lang === 'it' ? 'In attesa di avvio benchmark...' : 'Awaiting benchmark run...'}
                </div>
              )}
            </div>
          </div>

          {/* Streaming Response Output Box */}
          <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 shadow-xl">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                {lang === 'it' ? 'Risposta Streaming dal Modello' : 'Streaming Model Response'}
              </span>
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-slate-400 font-mono">
                  {tokensCount} {lang === 'it' ? 'token emessi' : 'tokens emitted'}
                </span>
              </div>
            </div>

            <div className="bg-slate-950 border border-slate-800/80 rounded-xl p-4 min-h-[140px] max-h-[260px] overflow-y-auto">
              {streamedText ? (
                renderResponseText(streamedText)
              ) : (
                <div className="text-xs text-slate-500 italic flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-slate-600" />
                  {lang === 'it' ? 'I token generati appariranno qui con il consumo energetico in tempo reale.' : 'Generated tokens will appear here alongside real-time power metrics.'}
                </div>
              )}
            </div>
          </div>

        </div>

      </div>

      {/* Benchmark Summary Scorecard & Equivalencies (Rendered when completed) */}
      {lastResult && (
        <div className="bg-gradient-to-b from-slate-900 to-slate-950 border border-emerald-500/30 rounded-2xl p-6 shadow-2xl space-y-6">
          
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-slate-800/80 pb-4">
            <div>
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-1 rounded-lg bg-emerald-500 text-slate-950 font-extrabold text-xs">
                  {lang === 'it' ? 'TEST COMPLETATO' : 'TEST COMPLETE'}
                </span>
                <h3 className="text-lg font-bold text-white">
                  {lastResult.modelName} ({lastResult.quantization})
                </h3>
              </div>
              <p className="text-xs text-slate-400 mt-1">
                {lastResult.hardware.name} • {lastResult.gridRegion.name} • {lastResult.isSimulated ? 'Simulated Physical Load' : 'Live Ollama Instance'}
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={handleCopyResult}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold border border-slate-700/60 transition-all"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copied JSON' : 'Export JSON'}
              </button>
            </div>
          </div>

          {/* Quantitative Metrics Matrix */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            
            <div className="bg-slate-950/70 border border-slate-800 p-3 rounded-xl">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-1">
                {lang === 'it' ? 'Token Totali' : 'Total Tokens'}
              </span>
              <span className="text-lg font-bold font-mono text-white">
                {lastResult.totalTokens}
              </span>
              <span className="text-[10px] text-slate-400 block mt-0.5">
                {lastResult.promptTokens} in / {lastResult.completionTokens} out
              </span>
            </div>

            <div className="bg-slate-950/70 border border-slate-800 p-3 rounded-xl">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-1">
                {lang === 'it' ? 'Tempo Totale' : 'Total Duration'}
              </span>
              <span className="text-lg font-bold font-mono text-teal-300">
                {(lastResult.totalDurationMs / 1000).toFixed(2)}s
              </span>
              <span className="text-[10px] text-slate-400 block mt-0.5">
                {lastResult.tokensPerSecond} tok/s avg
              </span>
            </div>

            <div className="bg-slate-950/70 border border-slate-800 p-3 rounded-xl">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-1">
                {lang === 'it' ? 'Potenza Media' : 'Average Power'}
              </span>
              <span className="text-lg font-bold font-mono text-amber-300">
                {lastResult.avgPowerWatts}W
              </span>
              <span className="text-[10px] text-slate-400 block mt-0.5">
                Peak: {lastResult.peakPowerWatts}W
              </span>
            </div>

            <div className="bg-slate-950/70 border border-slate-800 p-3 rounded-xl">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-1">
                {lang === 'it' ? 'Energia per Token' : 'Joules per Token'}
              </span>
              <span className="text-lg font-bold font-mono text-rose-300">
                {lastResult.joulesPerToken} J
              </span>
              <span className="text-[10px] text-slate-400 block mt-0.5">
                {(lastResult.whPerToken * 1000).toFixed(4)} mWh/tok
              </span>
            </div>

            <div className="bg-slate-950/70 border border-slate-800 p-3 rounded-xl">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-1">
                {lang === 'it' ? 'Per 1,000 Token' : 'Per 1,000 Tokens'}
              </span>
              <span className="text-lg font-bold font-mono text-emerald-300">
                {(lastResult.whPerToken * 1000).toFixed(3)} Wh
              </span>
              <span className="text-[10px] text-slate-400 block mt-0.5">
                {(lastResult.joulesPerToken * 1000).toFixed(0)} Joules
              </span>
            </div>

            <div className="bg-slate-950/70 border border-slate-800 p-3 rounded-xl">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-1">
                {lang === 'it' ? 'Costo Stimato' : 'Estimated Cost'}
              </span>
              <span className="text-lg font-bold font-mono text-purple-300">
                {lastResult.gridRegion.currencySymbol}{(lastResult.cost * 100).toFixed(4)}¢
              </span>
              <span className="text-[10px] text-slate-400 block mt-0.5">
                {lastResult.co2Grams.toFixed(4)}g CO2
              </span>
            </div>

          </div>

          {/* Real-World Equivalencies Bar */}
          <div className="border-t border-slate-800/80 pt-4">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-3 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
              {t.bench.equivalencies}
            </h4>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              
              <div className="flex items-center gap-3 bg-slate-950/60 p-3 rounded-xl border border-slate-800/60">
                <div className="p-2 rounded-lg bg-blue-500/10 text-blue-400">
                  <Smartphone className="w-4 h-4" />
                </div>
                <div>
                  <span className="font-bold text-slate-200 block">
                    {(lastResult.equivalencies.smartphoneCharges * 100).toFixed(2)}%
                  </span>
                  <span className="text-[11px] text-slate-400">
                    {lang === 'it' ? 'Ricarica smartphone (15Wh)' : 'Smartphone battery charge'}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-3 bg-slate-950/60 p-3 rounded-xl border border-slate-800/60">
                <div className="p-2 rounded-lg bg-emerald-500/10 text-emerald-400">
                  <Car className="w-4 h-4" />
                </div>
                <div>
                  <span className="font-bold text-slate-200 block">
                    {lastResult.equivalencies.electricCarMeters} m
                  </span>
                  <span className="text-[11px] text-slate-400">
                    {lang === 'it' ? 'Distanza in auto elettrica' : 'Electric car driving distance'}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-3 bg-slate-950/60 p-3 rounded-xl border border-slate-800/60">
                <div className="p-2 rounded-lg bg-teal-500/10 text-teal-400">
                  <Droplets className="w-4 h-4" />
                </div>
                <div>
                  <span className="font-bold text-slate-200 block">
                    {lastResult.equivalencies.boiledWaterMl} ml
                  </span>
                  <span className="text-[11px] text-slate-400">
                    {lang === 'it' ? 'Acqua portata ad ebollizione' : 'Water boiled to 100°C'}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-3 bg-slate-950/60 p-3 rounded-xl border border-slate-800/60">
                <div className="p-2 rounded-lg bg-amber-500/10 text-amber-400">
                  <Lightbulb className="w-4 h-4" />
                </div>
                <div>
                  <span className="font-bold text-slate-200 block">
                    {lastResult.equivalencies.ledBulbMinutes} min
                  </span>
                  <span className="text-[11px] text-slate-400">
                    {lang === 'it' ? 'Lampadina LED 9W accesa' : '9W LED bulb light duration'}
                  </span>
                </div>
              </div>

            </div>
          </div>

        </div>
      )}

    </div>
  );
};
