import React, { useState } from 'react';
import { Sliders, Plus, Trash2, Zap, Leaf, DollarSign, Gauge, Award, HardDrive, BarChart3 } from 'lucide-react';
import { OllamaModelInfo, HardwareProfile, QuantizationLevel, CarbonGridRegion, Language } from '../types';
import { OLLAMA_MODELS } from '../data/models';
import { QUANTIZATION_LEVELS } from '../data/quantization';
import { calculateModelMemoryGB, estimateTokenSpeed, calculatePowerDrawWatts } from '../utils/energyCalculator';
import { TRANSLATIONS } from '../data/translations';

interface ModelComparatorProps {
  lang: Language;
  selectedHardware: HardwareProfile;
  selectedRegion: CarbonGridRegion;
}

interface ComparisonSlot {
  id: string;
  model: OllamaModelInfo;
  quant: QuantizationLevel;
}

export const ModelComparator: React.FC<ModelComparatorProps> = ({
  lang,
  selectedHardware,
  selectedRegion
}) => {
  const t = TRANSLATIONS[lang];

  // Token volume slider (e.g. 1M tokens default)
  const [projectedTokens, setProjectedTokens] = useState<number>(1_000_000);

  // Slots to compare
  const [slots, setSlots] = useState<ComparisonSlot[]>([
    {
      id: 'slot-1',
      model: OLLAMA_MODELS.find(m => m.id === 'llama3.2:1b') || OLLAMA_MODELS[0],
      quant: QUANTIZATION_LEVELS.find(q => q.id === 'Q4_K_M') || QUANTIZATION_LEVELS[1]
    },
    {
      id: 'slot-2',
      model: OLLAMA_MODELS.find(m => m.id === 'deepseek-r1:8b') || OLLAMA_MODELS[4],
      quant: QUANTIZATION_LEVELS.find(q => q.id === 'Q4_K_M') || QUANTIZATION_LEVELS[1]
    },
    {
      id: 'slot-3',
      model: OLLAMA_MODELS.find(m => m.id === 'llama3.1:8b') || OLLAMA_MODELS[6],
      quant: QUANTIZATION_LEVELS.find(q => q.id === 'Q8_0') || QUANTIZATION_LEVELS[3]
    }
  ]);

  const handleAddModel = () => {
    if (slots.length >= 4) return;
    const remaining = OLLAMA_MODELS.find(m => !slots.some(s => s.model.id === m.id)) || OLLAMA_MODELS[0];
    setSlots([
      ...slots,
      {
        id: `slot-${Date.now()}`,
        model: remaining,
        quant: QUANTIZATION_LEVELS[1] // Q4_K_M
      }
    ]);
  };

  const handleRemoveSlot = (id: string) => {
    if (slots.length <= 1) return;
    setSlots(slots.filter(s => s.id !== id));
  };

  const handleUpdateSlot = (id: string, updates: Partial<ComparisonSlot>) => {
    setSlots(slots.map(s => s.id === id ? { ...s, ...updates } : s));
  };

  // Calculate metrics for all slots
  const evaluatedSlots = slots.map(slot => {
    const memoryGB = calculateModelMemoryGB(slot.model, slot.quant);
    const speeds = estimateTokenSpeed(slot.model, selectedHardware, slot.quant);
    const decodePowerWatts = calculatePowerDrawWatts(selectedHardware, 'decode', slot.model, slot.quant);
    
    // Time to generate 1 token = 1 / genTokensPerSec
    const secondsPerToken = 1 / Math.max(0.1, speeds.genTokensPerSec);
    const joulesPerToken = decodePowerWatts * secondsPerToken;
    const whPerToken = joulesPerToken / 3600;
    const tokensPerWh = 1 / Math.max(0.000001, whPerToken);

    // Projected total volume calculations
    const totalKWh = (whPerToken * projectedTokens) / 1000;
    const totalCost = totalKWh * selectedRegion.defaultCostPerKWh;
    const totalKgCO2 = (totalKWh * selectedRegion.gCO2PerKWh) / 1000;
    const totalHoursRuntime = (projectedTokens * secondsPerToken) / 3600;

    return {
      ...slot,
      memoryGB,
      speeds,
      decodePowerWatts,
      joulesPerToken: Number(joulesPerToken.toFixed(3)),
      whPerToken,
      tokensPerWh: Math.round(tokensPerWh),
      totalKWh: Number(totalKWh.toFixed(3)),
      totalCost: Number(totalCost.toFixed(2)),
      totalKgCO2: Number(totalKgCO2.toFixed(3)),
      totalHoursRuntime: Number(totalHoursRuntime.toFixed(1))
    };
  });

  // Find lowest joules/token for eco badge
  const minJoules = Math.min(...evaluatedSlots.map(s => s.joulesPerToken));
  const maxJoules = Math.max(...evaluatedSlots.map(s => s.joulesPerToken));

  return (
    <div className="space-y-6">
      
      {/* Header & Controls */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl">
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

          <div className="flex items-center gap-3">
            <button
              onClick={handleAddModel}
              disabled={slots.length >= 4}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 text-xs font-bold border border-slate-700 transition-all"
            >
              <Plus className="w-4 h-4 text-emerald-400" />
              {t.comparator.addModel} ({slots.length}/4)
            </button>
          </div>
        </div>

        {/* Projected Volume Slider */}
        <div className="mt-6 pt-5 border-t border-slate-800/80">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-2">
            <label className="text-xs font-bold uppercase tracking-wider text-slate-300">
              {t.comparator.projectedTokens}: <span className="text-emerald-400 font-mono text-sm">{projectedTokens.toLocaleString()} tokens</span>
            </label>
            <div className="flex items-center gap-1 text-[11px] font-mono">
              <button
                onClick={() => setProjectedTokens(100_000)}
                className={`px-2 py-0.5 rounded ${projectedTokens === 100_000 ? 'bg-emerald-500 text-slate-950 font-bold' : 'bg-slate-800 text-slate-400'}`}
              >
                100k
              </button>
              <button
                onClick={() => setProjectedTokens(1_000_000)}
                className={`px-2 py-0.5 rounded ${projectedTokens === 1_000_000 ? 'bg-emerald-500 text-slate-950 font-bold' : 'bg-slate-800 text-slate-400'}`}
              >
                1M (Standard)
              </button>
              <button
                onClick={() => setProjectedTokens(10_000_000)}
                className={`px-2 py-0.5 rounded ${projectedTokens === 10_000_000 ? 'bg-emerald-500 text-slate-950 font-bold' : 'bg-slate-800 text-slate-400'}`}
              >
                10M
              </button>
              <button
                onClick={() => setProjectedTokens(50_000_000)}
                className={`px-2 py-0.5 rounded ${projectedTokens === 50_000_000 ? 'bg-emerald-500 text-slate-950 font-bold' : 'bg-slate-800 text-slate-400'}`}
              >
                50M (Enterprise)
              </button>
            </div>
          </div>
          <input
            type="range"
            min={100_000}
            max={50_000_000}
            step={100_000}
            value={projectedTokens}
            onChange={(e) => setProjectedTokens(Number(e.target.value))}
            className="w-full accent-emerald-500 cursor-pointer"
          />
        </div>
      </div>

      {/* Side-by-Side Model Cards */}
      <div className={`grid grid-cols-1 md:grid-cols-2 lg:grid-cols-${slots.length} gap-4`}>
        {evaluatedSlots.map((slot) => {
          const isMostEco = slot.joulesPerToken === minJoules;
          return (
            <div
              key={slot.id}
              className={`bg-slate-900/90 border rounded-2xl p-5 shadow-xl transition-all relative flex flex-col justify-between ${
                isMostEco ? 'border-emerald-500/60 shadow-emerald-500/10' : 'border-slate-800'
              }`}
            >
              <div>
                
                {/* Header & Eco badge */}
                <div className="flex items-start justify-between gap-2 mb-3">
                  <div>
                    {isMostEco && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 text-[10px] font-bold uppercase mb-2">
                        <Award className="w-3 h-3" />
                        {lang === 'it' ? 'Massima Efficienza' : 'Most Energy Efficient'}
                      </span>
                    )}
                    <h3 className="font-bold text-white text-base">
                      {slot.model.name}
                    </h3>
                  </div>

                  {slots.length > 1 && (
                    <button
                      onClick={() => handleRemoveSlot(slot.id)}
                      className="p-1 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-slate-800 transition-colors"
                      title="Remove model"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>

                {/* Model & Quant Selectors */}
                <div className="space-y-2 mb-5">
                  <select
                    value={slot.model.id}
                    onChange={(e) => {
                      const found = OLLAMA_MODELS.find(m => m.id === e.target.value);
                      if (found) handleUpdateSlot(slot.id, { model: found });
                    }}
                    aria-label={t.bench.modelLabel}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-slate-200 font-semibold focus:outline-none focus:border-emerald-500"
                  >
                    {OLLAMA_MODELS.map(m => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.parameterLabel})
                      </option>
                    ))}
                  </select>

                  <select
                    value={slot.quant.id}
                    onChange={(e) => {
                      const found = QUANTIZATION_LEVELS.find(q => q.id === e.target.value);
                      if (found) handleUpdateSlot(slot.id, { quant: found });
                    }}
                    aria-label={t.bench.quantLabel}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-2.5 py-1.5 text-xs text-slate-200 font-semibold focus:outline-none focus:border-emerald-500"
                  >
                    {QUANTIZATION_LEVELS.map(q => (
                      <option key={q.id} value={q.id}>
                        {q.name}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Hardware Specs & Metrics */}
                <div className="space-y-3 border-t border-slate-800/80 pt-4 text-xs">
                  
                  <div className="flex justify-between items-center">
                    <span className="text-slate-400 flex items-center gap-1.5">
                      <HardDrive className="w-3.5 h-3.5 text-teal-400" />
                      VRAM Needed:
                    </span>
                    <span className="font-mono font-bold text-white">
                      {slot.memoryGB} GB
                    </span>
                  </div>

                  <div className="flex justify-between items-center">
                    <span className="text-slate-400 flex items-center gap-1.5">
                      <Gauge className="w-3.5 h-3.5 text-teal-400" />
                      Token Velocity:
                    </span>
                    <span className="font-mono font-bold text-teal-400">
                      {slot.speeds.genTokensPerSec} tok/s
                    </span>
                  </div>

                  <div className="flex justify-between items-center">
                    <span className="text-slate-400 flex items-center gap-1.5">
                      <Zap className="w-3.5 h-3.5 text-amber-400" />
                      Active Power Draw:
                    </span>
                    <span className="font-mono font-bold text-amber-400">
                      ~{slot.decodePowerWatts} W
                    </span>
                  </div>

                  <div className="flex justify-between items-center">
                    <span className="text-slate-400 flex items-center gap-1.5">
                      <Leaf className="w-3.5 h-3.5 text-rose-400" />
                      Joules / Token:
                    </span>
                    <span className={`font-mono font-bold ${isMostEco ? 'text-emerald-400' : 'text-slate-100'}`}>
                      {slot.joulesPerToken} J
                    </span>
                  </div>

                  <div className="flex justify-between items-center">
                    <span className="text-slate-400 flex items-center gap-1.5">
                      <Award className="w-3.5 h-3.5 text-emerald-400" />
                      Tokens / Watt-Hour:
                    </span>
                    <span className="font-mono font-bold text-emerald-400">
                      {slot.tokensPerWh.toLocaleString()}
                    </span>
                  </div>

                </div>

              </div>

              {/* Bottom Projected Volume Impact Box */}
              <div className="mt-5 pt-4 border-t border-slate-800 bg-slate-950/70 -mx-5 -mb-5 p-4 rounded-b-2xl">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-2">
                  Impact for {projectedTokens.toLocaleString()} Tokens:
                </span>
                
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                    <span className="text-[10px] text-slate-400 block">Energy</span>
                    <span className="text-xs font-bold font-mono text-emerald-400">
                      {slot.totalKWh} kWh
                    </span>
                  </div>

                  <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                    <span className="text-[10px] text-slate-400 block">Cost</span>
                    <span className="text-xs font-bold font-mono text-purple-400">
                      {selectedRegion.currencySymbol}{slot.totalCost}
                    </span>
                  </div>

                  <div className="bg-slate-900 p-2 rounded-lg border border-slate-800">
                    <span className="text-[10px] text-slate-400 block">Carbon</span>
                    <span className="text-xs font-bold font-mono text-amber-400">
                      {slot.totalKgCO2} kg
                    </span>
                  </div>
                </div>

                <div className="mt-2 text-[10px] text-slate-400 text-center font-mono">
                  Runtime: ~{slot.totalHoursRuntime} hours continuous
                </div>
              </div>

            </div>
          );
        })}
      </div>

      {/* Visual Relative Efficiency Comparison Bar Chart */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl">
        <h3 className="text-sm font-bold text-slate-200 mb-4 flex items-center gap-2">
          <BarChart3 className="w-4 h-4 text-emerald-400" />
          {lang === 'it' ? 'Confronto Diretto: Joule per Singolo Token (Minore = Migliore)' : 'Direct Comparison: Joules per Emitted Token (Lower is Better)'}
        </h3>

        <div className="space-y-3">
          {evaluatedSlots.map((slot) => {
            const pct = maxJoules > 0 ? (slot.joulesPerToken / maxJoules) * 100 : 50;
            return (
              <div key={slot.id} className="space-y-1">
                <div className="flex justify-between text-xs font-semibold">
                  <span className="text-slate-300">
                    {slot.model.name} <span className="text-slate-500">({slot.quant.name})</span>
                  </span>
                  <span className="font-mono text-slate-200">
                    {slot.joulesPerToken} Joules/token ({slot.totalKWh} kWh / 1M)
                  </span>
                </div>
                <div className="w-full bg-slate-950 rounded-full h-3 overflow-hidden p-0.5 border border-slate-800">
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
                </div>
              </div>
            );
          })}
        </div>
      </div>

    </div>
  );
};
